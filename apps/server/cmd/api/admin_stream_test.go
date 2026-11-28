package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strconv"
	"testing"
	"time"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/authz"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/errcodes"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/availability"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/ops"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database/dbgen"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/jwt"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/pubsub"
	"github.com/XYZLZ/MyPark/apps/server/internal/testsupport"
)

const adminStreamPath = "/v1/admin/stream"

// adminStreamEnv is the production handler at rsvNow over a real HTTP
// server, with both hubs fed by a real LISTEN connection.
type adminStreamEnv struct {
	*feeEnv
	hub      *availability.Hub
	adminHub *ops.AdminHub
	base     string
}

func newAdminStreamEnv(t *testing.T, mods ...func(*deps)) *adminStreamEnv {
	t.Helper()
	mods = append(mods, func(d *deps) {
		d.avail = newAvailabilityService(d.pool, d.clock)
		d.hub = availability.NewHub(d.avail, d.timers, d.log)
		d.adminHub = ops.NewAdminHub()
	})
	fe := newFeeEnv(t, mods...)
	e := &adminStreamEnv{feeEnv: fe, hub: fe.d.hub, adminHub: fe.d.adminHub}
	srv := httptest.NewServer(e.h)
	t.Cleanup(srv.Close)
	e.base = srv.URL
	// Registered after the server's cleanup, so the hubs close the streams
	// before the server waits on them.
	l := pubsub.New(e.db.App, e.d.log, pubsub.Handlers{
		LotChanged: e.hub.LotChanged, SpaceChanged: e.hub.SpaceChanged, LayoutChanged: e.hub.LayoutChanged,
		AlertChanged: e.adminHub.AlertChanged, ReservationChanged: e.adminHub.ReservationChanged,
		Reconnected: func() { e.hub.Resync(); e.adminHub.Resync() },
	})
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { defer close(done); _ = l.Run(ctx) }()
	t.Cleanup(func() { cancel(); <-done; e.hub.Close(); e.adminHub.Close() })
	deadline := time.Now().Add(frameWait)
	for !l.Connected() {
		if time.Now().After(deadline) {
			t.Fatal("listener did not connect")
		}
		time.Sleep(5 * time.Millisecond)
	}
	return e
}

// connect sends a stream request with token; it ends with the test unless
// the returned cancel ends it first.
func (e *adminStreamEnv) connect(token string) (*http.Response, context.CancelFunc) {
	e.t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	e.t.Cleanup(cancel)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, e.base+adminStreamPath, nil)
	if err != nil {
		e.t.Fatal(err)
	}
	req.Header.Set("Authorization", "Bearer "+token)
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		e.t.Fatalf("GET stream: %v", err)
	}
	e.t.Cleanup(func() { resp.Body.Close() })
	return resp, cancel
}

// openOK connects, checks the 200 and reads the five initial frames.
func (e *adminStreamEnv) openOK(token string) (initial []testsupport.SSEFrame, frames <-chan testsupport.SSEFrame, cancel context.CancelFunc) {
	e.t.Helper()
	resp, cancel := e.connect(token)
	if resp.StatusCode != http.StatusOK {
		var body map[string]any
		_ = json.NewDecoder(resp.Body).Decode(&body)
		e.t.Fatalf("status = %d %v, want 200", resp.StatusCode, body)
	}
	frames = testsupport.ReadSSE(resp.Body)
	for range 5 {
		initial = append(initial, testsupport.NextSSE(e.t, frames, frameWait))
	}
	return initial, frames, cancel
}

// refused connects and expects an error envelope before any frame.
func (e *adminStreamEnv) refused(token string, status int, code errcodes.Code) *http.Response {
	e.t.Helper()
	resp, _ := e.connect(token)
	var body map[string]any
	if err := json.NewDecoder(resp.Body).Decode(&body); err != nil {
		e.t.Fatalf("status %d: body is not JSON: %v", resp.StatusCode, err)
	}
	if resp.StatusCode != status || errCode(body) != string(code) {
		e.t.Fatalf("got %d %q, want %d %q", resp.StatusCode, errCode(body), status, code)
	}
	return resp
}

// nextEvent skips frames until one named name satisfies match.
func nextEvent(t *testing.T, frames <-chan testsupport.SSEFrame, name string, match func(map[string]any) bool) map[string]any {
	t.Helper()
	deadline := time.After(frameWait)
	for {
		select {
		case f, ok := <-frames:
			if !ok {
				t.Fatalf("stream ended before a matching %s event", name)
			}
			if f.Event != name {
				continue
			}
			var data map[string]any
			if err := json.Unmarshal([]byte(f.Data), &data); err != nil {
				t.Fatalf("%s data %q: %v", name, f.Data, err)
			}
			if match == nil || match(data) {
				return data
			}
		case <-deadline:
			t.Fatalf("no matching %s event within %v", name, frameWait)
		}
	}
}

func (e *adminStreamEnv) insertAlert(kind string, openedAt time.Time) string {
	e.t.Helper()
	var id string
	if err := e.db.Super.QueryRow(e.t.Context(),
		`insert into reconciliation_alerts (lot_id, kind, details, opened_at)
		 values ($1, $2, '{}'::jsonb, $3) returning public_id::text`, e.lotID, kind, openedAt).Scan(&id); err != nil {
		e.t.Fatal(err)
	}
	return id
}

func TestAdminStream_InitialFrames(t *testing.T) {
	e := newAdminStreamEnv(t)
	admin := e.mint(userSpec{role: authz.RoleAdmin, status: "active"})
	e.insertAlert("sensor_drift", rsvNow.Add(-2*time.Hour))
	latest := e.insertAlert("refund_failed", rsvNow.Add(-time.Hour))

	resp, _ := e.connect(admin.token)
	for k, v := range map[string]string{
		"Content-Type": "text/event-stream", "Cache-Control": "no-store", "X-Accel-Buffering": "no",
	} {
		if got := resp.Header.Get(k); got != v {
			t.Errorf("%s = %q, want %q", k, got, v)
		}
	}
	frames := testsupport.ReadSSE(resp.Body)
	if f := testsupport.NextSSE(t, frames, frameWait); f.Retry != "3000" || f.Event != "" {
		t.Fatalf("frame 1 = %+v, want retry: 3000", f)
	}
	snap := snapshotOf(t, testsupport.NextSSE(t, frames, frameWait))
	if snap.LotID.String() != e.publicID || snap.Capacity != 280 {
		t.Errorf("snapshot = %+v, want the pilot lot", snap)
	}
	f := testsupport.NextSSE(t, frames, frameWait)
	var spaces availability.SpacesMsg
	if err := json.Unmarshal([]byte(f.Data), &spaces); err != nil || f.Event != "spaces" || !spaces.Full() || len(spaces.Layout.Spaces) != 280 || len(spaces.Layout.Levels) != 4 {
		t.Fatalf("frame 3 = %+v (%v), want full spaces with 4 levels and 280", f, err)
	}
	f = testsupport.NextSSE(t, frames, frameWait)
	var alerts struct {
		OpenCount int `json:"open_count"`
		Latest    *struct {
			ID       string    `json:"id"`
			Kind     string    `json:"kind"`
			OpenedAt time.Time `json:"opened_at"`
		} `json:"latest"`
	}
	if err := json.Unmarshal([]byte(f.Data), &alerts); err != nil || f.Event != "alerts" || f.ID != "" {
		t.Fatalf("frame 4 = %+v (%v), want alerts", f, err)
	}
	if alerts.OpenCount != 2 || alerts.Latest == nil || alerts.Latest.ID != latest ||
		alerts.Latest.Kind != "refund_failed" || !alerts.Latest.OpenedAt.Equal(rsvNow.Add(-time.Hour)) {
		t.Errorf("alerts = %s, want 2 open, latest %s refund_failed", f.Data, latest)
	}
	f = testsupport.NextSSE(t, frames, frameWait)
	var system ops.SystemStatus
	if err := json.Unmarshal([]byte(f.Data), &system); err != nil || f.Event != "system" || system.API != "ok" ||
		system.Worker.Status != ops.HealthUnknown || !system.AsOf.Equal(rsvNow) {
		t.Fatalf("frame 5 = %+v (%v), want system", f, err)
	}

	// One period later: system, then heartbeat.
	e.clk.Advance(availability.HeartbeatEvery)
	if f := testsupport.NextSSE(t, frames, frameWait); f.Event != "system" {
		t.Fatalf("after 15 s = %+v, want system", f)
	}
	if f := testsupport.NextSSE(t, frames, frameWait); f.Event != "heartbeat" ||
		f.Data != `{"as_of":"`+e.clk.Now().Format(time.RFC3339)+`"}` {
		t.Fatalf("after 15 s = %+v, want heartbeat", f)
	}
}

func TestAdminStream_NoOpenAlertsIsNull(t *testing.T) {
	e := newAdminStreamEnv(t)
	initial, _, _ := e.openOK(e.mint(userSpec{role: authz.RoleAdmin, status: "active"}).token)
	if f := initial[3]; f.Event != "alerts" || f.Data != `{"open_count":0,"latest":null}` {
		t.Fatalf("alerts = %+v, want open_count 0 and latest null", f)
	}
}

func TestAdminStream_PushesChanges(t *testing.T) {
	e := newAdminStreamEnv(t)
	c := newAdminRsvCalls(e.feeEnv)
	d := testsupport.SeedDrivers(t, e.db, 1)[0]
	id := e.reserve(d, arrivalDec2) // before connecting: its insert is not an event here
	initial, frames, _ := e.openOK(c.admin.token)
	sent := snapshotOf(t, initial[1]).Version

	if code, body := c.cancel(id, cancelBody("full")); code != http.StatusOK {
		t.Fatalf("cancel = %d %v", code, body)
	}
	if got := nextEvent(t, frames, "reservations", nil); got["id"] != id || got["status"] != "cancelled" || len(got) != 2 {
		t.Fatalf("reservations = %v, want {id: %s, status: cancelled}", got, id)
	}

	// Past the coalescing window, so the next lot change pushes at once.
	e.clk.Advance(availability.CoalesceWindow)
	if rec := e.serve(jsonReq("POST", "/v1/admin/spaces/E010/out-of-service", map[string]any{"reason": "Sensor fault"}), c.admin.token); rec.Code != http.StatusOK {
		t.Fatalf("out of service = %d %s", rec.Code, rec.Body)
	}
	// The spaces delta needs no query, so it usually comes first.
	var gotAvail, gotSpaces bool
	deadline := time.After(frameWait)
	for !gotAvail || !gotSpaces {
		var f testsupport.SSEFrame
		select {
		case f = <-frames:
		case <-deadline:
			t.Fatalf("availability %v, spaces %v within %v; want both", gotAvail, gotSpaces, frameWait)
		}
		switch f.Event {
		case "availability":
			if snap := snapshotOf(t, f); snap.EffectiveCapacity == 279 {
				if snap.Version <= sent {
					t.Errorf("version %d, want newer than %d", snap.Version, sent)
				}
				gotAvail = true
			}
		case "spaces":
			var msg availability.SpacesMsg
			if err := json.Unmarshal([]byte(f.Data), &msg); err != nil {
				t.Fatal(err)
			}
			want := availability.SpacesMsg{Deltas: []availability.SpaceDelta{{Code: "E010", State: "out_of_service"}}}
			gotSpaces = gotSpaces || reflect.DeepEqual(msg, want)
		}
	}

	alertID := e.insertAlert("sensor_drift", rsvNow)
	got := nextEvent(t, frames, "alerts", nil)
	if got["open_count"] != 1.0 || field(got, "latest.id") != alertID || field(got, "latest.kind") != "sensor_drift" {
		t.Fatalf("alerts = %v, want open_count 1 and latest %s", got, alertID)
	}
	if _, err := e.db.Super.Exec(t.Context(), `update reconciliation_alerts set resolved_at = $2 where public_id = $1`, alertID, rsvNow); err != nil {
		t.Fatal(err)
	}
	if got := nextEvent(t, frames, "alerts", nil); got["open_count"] != 0.0 || got["latest"] != nil {
		t.Fatalf("alerts after resolve = %v, want 0 and null", got)
	}
}

func TestAdminStream_EndsAtTokenTTL(t *testing.T) {
	e := newAdminStreamEnv(t)
	_, frames, _ := e.openOK(e.mint(userSpec{role: authz.RoleAdmin, status: "active"}).token)
	e.clk.Advance(jwt.AccessTTL - time.Second)
	select {
	case _, ok := <-frames:
		if !ok {
			t.Fatal("stream ended before the token lifetime")
		}
	case <-time.After(frameWait):
		t.Fatal("no frame within the token lifetime")
	}
	e.clk.Advance(time.Second)
	deadline := time.After(frameWait)
	for {
		select {
		case _, ok := <-frames:
			if !ok {
				return // EOF: the server ended the response cleanly
			}
		case <-deadline:
			t.Fatal("stream still open after the token lifetime")
		}
	}
}

func TestAdminStream_Caps(t *testing.T) {
	e := newAdminStreamEnv(t, withConfig(t, map[string]string{"ADMIN_SSE_MAX_STREAMS": "1"}))
	first := e.mint(userSpec{role: authz.RoleAdmin, status: "active"})
	second := e.mint(userSpec{role: authz.RoleAdmin, status: "active"})
	driver := e.mint(userSpec{role: authz.RoleDriver, status: "active", legalOK: true})

	resp := e.refused(driver.token, http.StatusForbidden, errcodes.AuthForbidden)
	if ct := resp.Header.Get("Content-Type"); ct == "text/event-stream" {
		t.Errorf("driver got an event stream")
	}

	_, _, cancel := e.openOK(first.token)
	resp = e.refused(second.token, http.StatusTooManyRequests, errcodes.RateLimitExceeded)
	if got := resp.Header.Get("Retry-After"); got != "10" {
		t.Errorf("Retry-After = %q, want 10", got)
	}

	// Leaving frees the slot.
	cancel()
	deadline := time.Now().Add(frameWait)
	for {
		resp, _ := e.connect(second.token)
		if resp.StatusCode == http.StatusOK {
			return
		}
		resp.Body.Close()
		if time.Now().After(deadline) {
			t.Fatalf("second admin still refused (%d) after the first left", resp.StatusCode)
		}
		time.Sleep(20 * time.Millisecond)
	}
}

func TestAdminStream_TwoAdminsSameIP(t *testing.T) {
	e := newAdminStreamEnv(t)
	a := e.mint(userSpec{role: authz.RoleAdmin, status: "active"})
	b := e.mint(userSpec{role: authz.RoleAdmin, status: "active"})
	// Every connection comes from 127.0.0.1, as every admin comes from the BFF.
	for i := range ops.StreamsPerAdmin {
		if initial, _, _ := e.openOK(a.token); initial[0].Retry != "3000" {
			t.Fatalf("admin a tab %d: first frame %+v", i+1, initial[0])
		}
	}
	if initial, _, _ := e.openOK(b.token); initial[1].Event != "availability" ||
		initial[1].ID != strconv.FormatInt(snapshotOf(t, initial[1]).Version, 10) {
		t.Fatalf("admin b: %+v", initial[1])
	}
	e.refused(a.token, http.StatusTooManyRequests, errcodes.RateLimitExceeded)
}

// A level, block or space change sends a full spaces frame to the admin
// stream: a delta for a code the client does not know would be ignored.
func TestAdminStream_LayoutChangeFullFrame(t *testing.T) {
	e := newAdminStreamEnv(t)
	_, frames, _ := e.openOK(e.mint(userSpec{role: authz.RoleAdmin, status: "active"}).token)

	if _, err := e.db.Super.Exec(t.Context(), `insert into spaces (lot_id, code, block_id)
		select $1, 'S001', bl.id from lot_blocks bl join lot_levels lv on lv.id = bl.level_id
		where lv.lot_id = $1 and lv.code = 'N1' and bl.code = 'A'`, e.lotID); err != nil {
		t.Fatal(err)
	}
	if err := dbgen.New(e.db.Super).NotifyLayoutChanged(t.Context(), strconv.FormatInt(e.lotID, 10)); err != nil {
		t.Fatal(err)
	}

	var msg availability.SpacesMsg
	deadline := time.After(frameWait)
	for msg.Layout == nil {
		select {
		case f := <-frames:
			if f.Event != "spaces" {
				continue
			}
			if err := json.Unmarshal([]byte(f.Data), &msg); err != nil {
				t.Fatal(err)
			}
		case <-deadline:
			t.Fatalf("no full spaces frame within %v of the layout change", frameWait)
		}
	}
	if len(msg.Layout.Spaces) != 281 || len(msg.Layout.Levels) != 4 {
		t.Fatalf("full frame has %d spaces and %d levels, want 281 and 4", len(msg.Layout.Spaces), len(msg.Layout.Levels))
	}
	var s001 *availability.SpaceState
	for i := range msg.Layout.Spaces {
		if msg.Layout.Spaces[i].Code == "S001" {
			s001 = &msg.Layout.Spaces[i]
		}
	}
	if want := (availability.SpaceState{Code: "S001", State: "free", Kind: "standard", Level: "N1", Block: "A"}); s001 == nil || *s001 != want {
		t.Fatalf("S001 in the full frame = %+v, want %+v", s001, want)
	}
}
