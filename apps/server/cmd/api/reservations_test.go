package main

import (
	"bytes"
	"encoding/base64"
	"log/slog"
	"net/http"
	"net/url"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/authz"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/tariffs"
	"github.com/XYZLZ/MyPark/apps/server/internal/testsupport"
)

// rsvNow is the fixed test time of the reservation tests (design 7.3 examples).
var rsvNow = time.Date(2026, 12, 1, 13, 58, 10, 0, time.UTC)

// rsvEnv is the production handler over the seeded pilot lot, with the clock
// at rsvNow and seeded drivers who can sign in.
type rsvEnv struct {
	*lotEnv
	logs *bytes.Buffer
}

func newRsvEnv(t *testing.T) *rsvEnv {
	t.Helper()
	logs := &bytes.Buffer{}
	e := newLotEnv(t, func(d *deps) { d.log = slog.New(slog.NewTextHandler(logs, nil)) })
	// Before any token is signed, so the tokens are valid at rsvNow.
	e.clk.Set(rsvNow)
	return &rsvEnv{lotEnv: e, logs: logs}
}

// token opens a session for a seeded driver and signs its access token.
func (e *rsvEnv) token(d testsupport.Driver) string {
	e.t.Helper()
	var session uuid.UUID
	err := e.db.Super.QueryRow(e.t.Context(),
		`insert into auth_sessions (user_id, client_kind, absolute_expires_at) values ($1, 'web', $2) returning public_id`,
		d.UserID, e.clk.Now().Add(24*time.Hour)).Scan(&session)
	if err != nil {
		e.t.Fatalf("insert session: %v", err)
	}
	tok, _, err := e.signer.Sign(d.PublicID, session, authz.RoleDriver)
	if err != nil {
		e.t.Fatalf("sign: %v", err)
	}
	return tok
}

// post sends a JSON body as the driver and decodes the answer.
func (e *rsvEnv) post(token, path string, body any) (int, map[string]any) {
	e.t.Helper()
	rec := e.serve(jsonReq(http.MethodPost, path, body), token)
	return rec.Code, decodeBody(e.t, rec)
}

func (e *rsvEnv) createBody(d testsupport.Driver, arrival string) map[string]any {
	return map[string]any{"lot_id": e.publicID, "vehicle_id": d.VehicleID.String(), "arrival_at": arrival}
}

func (e *rsvEnv) count(query string, args ...any) int {
	e.t.Helper()
	var n int
	if err := e.db.App.QueryRow(e.t.Context(), query, args...).Scan(&n); err != nil {
		e.t.Fatalf("count: %v", err)
	}
	return n
}

// field reads a nested value of a decoded body by dotted path.
func field(body map[string]any, path string) any {
	var cur any = body
	for _, k := range strings.Split(path, ".") {
		m, ok := cur.(map[string]any)
		if !ok {
			return nil
		}
		cur = m[k]
	}
	return cur
}

const arrival1502 = "2026-12-01T15:02:00Z"

func TestCreate_Success(t *testing.T) {
	e := newRsvEnv(t)
	d := testsupport.SeedDrivers(t, e.db, 1)[0]
	code, body := e.post(e.token(d), "/v1/reservations", e.createBody(d, arrival1502))
	if code != http.StatusCreated {
		t.Fatalf("create = %d %v, want 201", code, body)
	}
	for path, want := range map[string]any{
		"data.arrival_at":            "2026-12-01T15:05:00Z",
		"data.hold_window.starts_at": "2026-12-01T14:50:00Z",
		"data.hold_window.ends_at":   "2026-12-01T15:25:00Z",
		"data.status":                "pending_payment",
		"data.fee_cents":             float64(tariffs.DefaultTariff().ReservationFee),
		"data.payment_due_at":        "2026-12-01T14:08:10Z",
		"data.lot_id":                e.publicID,
		"data.vehicle.id":            d.VehicleID.String(),
	} {
		if got := field(body, path); got != want {
			t.Errorf("%s = %v, want %v", path, got, want)
		}
	}
	if n := e.count(`select count(*) from reservation_slot_loads where lot_id = $1 and held = 1`, e.lotID); n != 7 {
		t.Errorf("slot rows held 1 = %d, want 7", n)
	}
	testsupport.AssertSlotInvariant(t, e.db.App, e.lotID)
}

func TestCreate_ChecksInOrder(t *testing.T) {
	type tc struct {
		name   string
		status int
		code   string
		// setup prepares the env and returns the actor and the arrival to send.
		setup func(e *rsvEnv, actor, other testsupport.Driver) (testsupport.Driver, string, map[string]any)
	}
	exec := func(t *testing.T, e *rsvEnv, q string, args ...any) {
		t.Helper()
		if _, err := e.db.Super.Exec(t.Context(), q, args...); err != nil {
			t.Fatalf("setup %q: %v", q, err)
		}
	}
	cases := []tc{
		{"unknown lot", 404, "lot.not_found", func(e *rsvEnv, a, _ testsupport.Driver) (testsupport.Driver, string, map[string]any) {
			b := e.createBody(a, arrival1502)
			b["lot_id"] = uuid.NewString()
			return a, "", b
		}},
		{"other drivers vehicle", 404, "vehicle.not_found", func(e *rsvEnv, a, o testsupport.Driver) (testsupport.Driver, string, map[string]any) {
			b := e.createBody(a, arrival1502)
			b["vehicle_id"] = o.VehicleID.String()
			return a, "", b
		}},
		{"blocked", 409, "reservation.blocked_no_shows", func(e *rsvEnv, a, _ testsupport.Driver) (testsupport.Driver, string, map[string]any) {
			exec(e.t, e, `update users set reservation_blocked_until = $2 where id = $1`, a.UserID, rsvNow.Add(24*time.Hour))
			return a, arrival1502, nil
		}},
		{"lot closed", 409, "reservation.lot_closed", func(e *rsvEnv, a, _ testsupport.Driver) (testsupport.Driver, string, map[string]any) {
			exec(e.t, e, `update lots set status = 'closed' where id = $1`, e.lotID)
			return a, arrival1502, nil
		}},
		{"arrival in the past", 422, "reservation.arrival_in_past", func(e *rsvEnv, a, _ testsupport.Driver) (testsupport.Driver, string, map[string]any) {
			return a, "2026-12-01T13:00:00Z", nil
		}},
		{"beyond horizon", 422, "reservation.beyond_horizon", func(e *rsvEnv, a, _ testsupport.Driver) (testsupport.Driver, string, map[string]any) {
			return a, rsvNow.Add(8 * 24 * time.Hour).Format(time.RFC3339), nil
		}},
		{"active exists", 409, "reservation.active_exists", func(e *rsvEnv, a, _ testsupport.Driver) (testsupport.Driver, string, map[string]any) {
			if code, body := e.post(e.token(a), "/v1/reservations", e.createBody(a, arrival1502)); code != http.StatusCreated {
				e.t.Fatalf("first create = %d %v", code, body)
			}
			return a, "2026-12-01T16:00:00Z", nil
		}},
		{"no space now", 409, "reservation.no_space_now", func(e *rsvEnv, a, _ testsupport.Driver) (testsupport.Driver, string, map[string]any) {
			testsupport.FillLot(e.t, e.db, e.lotID, 280, rsvNow)
			return a, rsvNow.Add(10 * time.Minute).Format(time.RFC3339), nil
		}},
		{"blocked and closed answers blocked", 409, "reservation.blocked_no_shows", func(e *rsvEnv, a, _ testsupport.Driver) (testsupport.Driver, string, map[string]any) {
			exec(e.t, e, `update users set reservation_blocked_until = $2 where id = $1`, a.UserID, rsvNow.Add(24*time.Hour))
			exec(e.t, e, `update lots set status = 'closed' where id = $1`, e.lotID)
			return a, arrival1502, nil
		}},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			e := newRsvEnv(t)
			ds := testsupport.SeedDrivers(t, e.db, 2)
			actor, arrival, body := c.setup(e, ds[0], ds[1])
			if body == nil {
				body = e.createBody(actor, arrival)
			}
			code, got := e.post(e.token(actor), "/v1/reservations", body)
			if code != c.status || errCode(got) != c.code {
				t.Fatalf("create = %d %v, want %d %s", code, got, c.status, c.code)
			}
			if c.code == "reservation.blocked_no_shows" && field(got, "error.details.blocked_until") == nil {
				t.Errorf("blocked_no_shows without details.blocked_until: %v", got)
			}
			testsupport.AssertSlotInvariant(t, e.db.App, e.lotID)
		})
	}
}

func TestCreate_ZeroFeeTariffIs500(t *testing.T) {
	e := newRsvEnv(t)
	d := testsupport.SeedDrivers(t, e.db, 1)[0]
	if _, err := e.db.Super.Exec(t.Context(),
		`insert into tariff_versions (lot_id, effective_from, first_hour_cents, additional_hour_cents, exit_grace_min,
		                              post_payment_exit_min, daily_cap_cents, lost_ticket_cents, reservation_fee_cents)
		 select lot_id, '2026-11-15T00:00:00Z', first_hour_cents, additional_hour_cents, exit_grace_min,
		        post_payment_exit_min, daily_cap_cents, lost_ticket_cents, 0
		 from tariff_versions where lot_id = $1 limit 1`, e.lotID); err != nil {
		t.Fatal(err)
	}
	code, body := e.post(e.token(d), "/v1/reservations", e.createBody(d, arrival1502))
	if code != http.StatusInternalServerError || errCode(body) != "internal.unexpected" {
		t.Fatalf("create = %d %v, want 500 internal.unexpected", code, body)
	}
	if n := e.count(`select count(*) from reservations`); n != 0 {
		t.Errorf("reservations stored = %d, want 0", n)
	}
	if !strings.Contains(e.logs.String(), "reservation_fee_cents") {
		t.Errorf("log has no cause for the zero fee: %s", e.logs)
	}
	testsupport.AssertSlotInvariant(t, e.db.App, e.lotID)
}

func TestCreate_OneActiveUnderParallelism(t *testing.T) {
	e := newRsvEnv(t)
	d := testsupport.SeedDrivers(t, e.db, 1)[0]
	tok := e.token(d)
	const n = 10
	type res struct {
		code int
		err  string
	}
	out := make(chan res, n)
	for i := range n {
		go func() {
			arrival := rsvNow.Add(time.Hour + time.Duration(i)*5*time.Minute).Format(time.RFC3339)
			code, body := e.post(tok, "/v1/reservations", e.createBody(d, arrival))
			out <- res{code, errCode(body)}
		}()
	}
	created, active := 0, 0
	for range n {
		r := <-out
		switch {
		case r.code == http.StatusCreated:
			created++
		case r.code == http.StatusConflict && r.err == "reservation.active_exists":
			active++
		default:
			t.Errorf("unexpected answer %d %s", r.code, r.err)
		}
	}
	if created != 1 || active != n-1 {
		t.Errorf("created = %d, active_exists = %d, want 1 and %d", created, active, n-1)
	}
	testsupport.AssertSlotInvariant(t, e.db.App, e.lotID)
}

func TestQuote_ReadOnly(t *testing.T) {
	e := newRsvEnv(t)
	d := testsupport.SeedDrivers(t, e.db, 1)[0]
	code, body := e.post(e.token(d), "/v1/reservations/quote",
		map[string]any{"lot_id": e.publicID, "arrival_at": arrival1502, "vehicle_id": d.VehicleID.String()})
	if code != http.StatusOK {
		t.Fatalf("quote = %d %v, want 200", code, body)
	}
	for path, want := range map[string]any{
		"data.arrival_at":            "2026-12-01T15:05:00Z",
		"data.hold_window.starts_at": "2026-12-01T14:50:00Z",
		"data.hold_window.ends_at":   "2026-12-01T15:25:00Z",
		"data.fee_cents":             float64(tariffs.DefaultTariff().ReservationFee),
		"data.payment_timeout_min":   float64(10),
		"data.lot_id":                e.publicID,
	} {
		if got := field(body, path); got != want {
			t.Errorf("%s = %v, want %v", path, got, want)
		}
	}
	if n := e.count(`select count(*) from reservations`); n != 0 {
		t.Errorf("reservations = %d, want 0", n)
	}
	if n := e.count(`select count(*) from reservation_slot_loads`); n != 0 {
		t.Errorf("slot rows = %d, want 0", n)
	}
	testsupport.AssertSlotInvariant(t, e.db.App, e.lotID)
}

func TestQuote_SameErrorsAsCreate(t *testing.T) {
	cases := []struct {
		name    string
		code    string
		arrival string
		setup   func(e *rsvEnv, d testsupport.Driver)
	}{
		{"past", "reservation.arrival_in_past", "2026-12-01T13:00:00Z", nil},
		{"beyond horizon", "reservation.beyond_horizon", rsvNow.Add(8 * 24 * time.Hour).Format(time.RFC3339), nil},
		{"blocked", "reservation.blocked_no_shows", arrival1502, func(e *rsvEnv, d testsupport.Driver) {
			if _, err := e.db.Super.Exec(t.Context(), `update users set reservation_blocked_until = $2 where id = $1`,
				d.UserID, rsvNow.Add(time.Hour)); err != nil {
				e.t.Fatal(err)
			}
		}},
		{"active exists", "reservation.active_exists", arrival1502, func(e *rsvEnv, d testsupport.Driver) {
			if code, body := e.post(e.token(d), "/v1/reservations", e.createBody(d, arrival1502)); code != http.StatusCreated {
				e.t.Fatalf("create = %d %v", code, body)
			}
		}},
		{"capacity reached", "reservation.capacity_reached", arrival1502, func(e *rsvEnv, _ testsupport.Driver) {
			e.fillWindow(84)
		}},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			e := newRsvEnv(t)
			d := testsupport.SeedDrivers(t, e.db, 1)[0]
			if c.setup != nil {
				c.setup(e, d)
			}
			code, body := e.post(e.token(d), "/v1/reservations/quote",
				map[string]any{"lot_id": e.publicID, "arrival_at": c.arrival})
			if code < 400 || errCode(body) != c.code {
				t.Fatalf("quote = %d %v, want error %s", code, body, c.code)
			}
			testsupport.AssertSlotInvariant(t, e.db.App, e.lotID)
		})
	}
}

// Review Focus 1: any offset or fraction normalizes to the UTC 5-minute
// boundary, never a 422 and never a window off by an offset.
func TestQuote_OffsetArrivalNormalized(t *testing.T) {
	for in, want := range map[string]string{
		"2026-12-01T11:02:30.5-04:00": "2026-12-01T15:05:00Z",
		"2026-12-01T15:00:00.000Z":    "2026-12-01T15:00:00Z",
	} {
		t.Run(in, func(t *testing.T) {
			e := newRsvEnv(t)
			d := testsupport.SeedDrivers(t, e.db, 1)[0]
			code, body := e.post(e.token(d), "/v1/reservations/quote",
				map[string]any{"lot_id": e.publicID, "arrival_at": in})
			if code != http.StatusOK {
				t.Fatalf("quote = %d %v, want 200", code, body)
			}
			if got := field(body, "data.arrival_at"); got != want {
				t.Errorf("arrival_at = %v, want %s", got, want)
			}
			testsupport.AssertSlotInvariant(t, e.db.App, e.lotID)
		})
	}
}

// A quote with a vehicle_id must fail fast behind a writer holding the vehicle
// row (M3B-55): 500 within the lock timeout, never a hang. The 15s timer is
// only the hang detector.
func TestQuote_BlockedVehicleLockFailsFast(t *testing.T) {
	e := newRsvEnv(t)
	d := testsupport.SeedDrivers(t, e.db, 1)[0]
	tok := e.token(d)
	tx, err := e.db.Super.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(t.Context()) }()
	if _, err := tx.Exec(t.Context(), `select 1 from vehicles where public_id = $1 for update`, d.VehicleID); err != nil {
		t.Fatal(err)
	}
	type res struct {
		code int
		body map[string]any
	}
	done := make(chan res, 1)
	go func() {
		code, body := e.post(tok, "/v1/reservations/quote",
			map[string]any{"lot_id": e.publicID, "arrival_at": arrival1502, "vehicle_id": d.VehicleID.String()})
		done <- res{code, body}
	}()
	select {
	case r := <-done:
		if r.code != http.StatusInternalServerError || errCode(r.body) != "internal.unexpected" {
			t.Fatalf("quote = %d %v, want 500 internal.unexpected", r.code, r.body)
		}
	case <-time.After(15 * time.Second):
		t.Fatal("quote hung behind a locked vehicle row")
	}
}

// do sends a JSON request as the driver and decodes the answer.
func (e *rsvEnv) do(token, method, path string, body any) (int, map[string]any) {
	e.t.Helper()
	rec := e.serve(jsonReq(method, path, body), token)
	return rec.Code, decodeBody(e.t, rec)
}

func TestGetReservation_Representation(t *testing.T) {
	e := newRsvEnv(t)
	d := testsupport.SeedDrivers(t, e.db, 1)[0]
	tok := e.token(d)
	code, created := e.post(tok, "/v1/reservations", e.createBody(d, arrival1502))
	if code != http.StatusCreated {
		t.Fatalf("create = %d %v", code, created)
	}
	id := field(created, "data.id").(string)
	code, body := e.do(tok, http.MethodGet, "/v1/reservations/"+id, nil)
	if code != http.StatusOK {
		t.Fatalf("get = %d %v, want 200", code, body)
	}
	data, _ := body["data"].(map[string]any)
	for _, k := range []string{
		"id", "lot_id", "vehicle", "arrival_at", "hold_window", "status", "fee_cents", "payment_due_at", "created_at",
		"confirmed_at", "cancelled_at", "cancelled_by", "refund_reason", "checked_in_at", "completed_at", "expired_at",
		"latest_payment", "refund", "stay",
	} {
		if _, ok := data[k]; !ok {
			t.Errorf("data has no key %q", k)
		}
	}
	for path, want := range map[string]any{
		"data.id": id, "data.lot_id": e.publicID, "data.status": "pending_payment",
		"data.vehicle.id": d.VehicleID.String(), "data.vehicle.make": "Toyota", "data.vehicle.model": "Corolla",
		"data.vehicle.color": "Gris", "data.hold_window.starts_at": "2026-12-01T14:50:00Z",
		"data.hold_window.ends_at": "2026-12-01T15:25:00Z", "data.arrival_at": "2026-12-01T15:05:00Z",
		"data.latest_payment": nil, "data.refund": nil, "data.stay": nil, "data.confirmed_at": nil,
		"data.cancelled_at": nil, "data.cancelled_by": nil, "data.refund_reason": nil,
	} {
		if got := field(body, path); got != want {
			t.Errorf("%s = %v, want %v", path, got, want)
		}
	}
	if s, _ := field(body, "data.vehicle.plate_display").(string); s == "" {
		t.Error("vehicle.plate_display is empty")
	}
	testsupport.AssertSlotInvariant(t, e.db.App, e.lotID)
}

// Review Focus 5 (M3B-33): a malformed id, an unknown id and another driver's
// id answer the same 404 on every {id} route.
func TestReservations_GarbageIDsAre404(t *testing.T) {
	e := newRsvEnv(t)
	ds := testsupport.SeedDrivers(t, e.db, 2)
	foreign := e.seedRes(ds[1], "confirmed", rsvAt(time.Hour))
	tok := e.token(ds[0])
	for _, method := range []string{http.MethodGet, http.MethodPatch} {
		var bodies []map[string]any
		for _, x := range []string{"abc", uuid.NewString(), foreign.String()} {
			var req any
			if method == http.MethodPatch {
				req = map[string]any{"vehicle_id": ds[0].VehicleID.String()}
			}
			code, body := e.do(tok, method, "/v1/reservations/"+x, req)
			if code != http.StatusNotFound || errCode(body) != "reservation.not_found" {
				t.Fatalf("%s %s = %d %v, want 404 reservation.not_found", method, x, code, body)
			}
			delete(body["meta"].(map[string]any), "request_id")
			bodies = append(bodies, body)
		}
		for _, b := range bodies[1:] {
			if !reflect.DeepEqual(bodies[0], b) {
				t.Errorf("%s: 404 bodies differ: %v vs %v", method, bodies[0], b)
			}
		}
	}
	testsupport.AssertSlotInvariant(t, e.db.App, e.lotID)
}

func TestListReservations_ScopesAndPaging(t *testing.T) {
	e := newRsvEnv(t)
	d := testsupport.SeedDrivers(t, e.db, 1)[0]
	tok := e.token(d)
	var past []string // newest arrival first
	for i, st := range []string{"cancelled", "expired_unpaid", "completed"} {
		past = append([]string{e.seedRes(d, st, rsvAt(-time.Duration(3-i)*24*time.Hour)).String()}, past...)
	}
	active := e.seedRes(d, "confirmed", rsvAt(time.Hour)).String()

	ids := func(body map[string]any) []string {
		var out []string
		for _, it := range body["data"].([]any) {
			out = append(out, it.(map[string]any)["id"].(string))
		}
		return out
	}
	list := func(q string) (int, map[string]any) { return e.do(tok, http.MethodGet, "/v1/reservations"+q, nil) }

	for _, c := range []struct {
		q    string
		want []string
	}{{"?scope=active", []string{active}}, {"", []string{active}}, {"?scope=past", past}} {
		code, body := list(c.q)
		if got := ids(body); code != http.StatusOK || !reflect.DeepEqual(got, c.want) {
			t.Errorf("list %q = %d %v, want %v", c.q, code, got, c.want)
		}
	}
	code, p1 := list("?scope=past&limit=2")
	next, _ := field(p1, "meta.page.next_cursor").(string)
	if got := ids(p1); code != http.StatusOK || !reflect.DeepEqual(got, past[:2]) || next == "" || field(p1, "meta.page.limit") != 2.0 {
		t.Fatalf("page 1 = %d %v next %q, want %v and a cursor", code, got, next, past[:2])
	}
	code, p2 := list("?scope=past&limit=2&cursor=" + url.QueryEscape(next))
	if got := ids(p2); code != http.StatusOK || !reflect.DeepEqual(got, past[2:]) || field(p2, "meta.page.next_cursor") != nil {
		t.Errorf("page 2 = %d %v, want %v and no cursor", code, got, past[2:])
	}
	other := testsupport.SeedDrivers(t, e.db, 1)[0]
	if code, body := e.do(e.token(other), http.MethodGet, "/v1/reservations?scope=past", nil); code != http.StatusOK || len(ids(body)) != 0 {
		t.Errorf("other driver list = %d %v, want empty", code, body)
	}
	testsupport.AssertSlotInvariant(t, e.db.App, e.lotID)
}

// Review Focus 5: a bad scope, limit or cursor is a 422 naming the field, never a 500.
func TestListReservations_BadCursorOrScope(t *testing.T) {
	e := newRsvEnv(t)
	d := testsupport.SeedDrivers(t, e.db, 1)[0]
	tok := e.token(d)
	enc := base64.RawURLEncoding.EncodeToString
	for q, fieldName := range map[string]string{
		"?scope=foo": "scope", "?limit=0": "limit", "?limit=51": "limit", "?limit=abc": "limit",
		"?cursor=!!": "cursor", "?cursor=" + enc([]byte("not a cursor")): "cursor",
		"?cursor=" + enc([]byte("2026-12-01T15:00:00Z|not-a-uuid")): "cursor",
	} {
		code, body := e.do(tok, http.MethodGet, "/v1/reservations"+q, nil)
		if code != http.StatusUnprocessableEntity || errCode(body) != "validation.failed" {
			t.Errorf("list %q = %d %v, want 422 validation.failed", q, code, body)
			continue
		}
		fields, _ := field(body, "error.details.fields").([]any)
		if len(fields) != 1 || fields[0].(map[string]any)["field"] != fieldName {
			t.Errorf("list %q names %v, want field %q", q, fields, fieldName)
		}
	}
}

func TestChangeVehicle(t *testing.T) {
	patch := func(e *rsvEnv, d testsupport.Driver, id uuid.UUID, vehicle string) (int, map[string]any) {
		return e.do(e.token(d), http.MethodPatch, "/v1/reservations/"+id.String(), map[string]any{"vehicle_id": vehicle})
	}
	secondVehicle := func(e *rsvEnv, d testsupport.Driver) uuid.UUID {
		var v uuid.UUID
		if err := e.db.Super.QueryRow(e.t.Context(),
			`insert into vehicles (user_id, plate_normalized, plate_display, make, model, color)
			 values ($1, 'ZZ' || upper(substr(md5(random()::text), 1, 6)), 'ZZ1234', 'Honda', 'Civic', 'Rojo')
			 returning public_id`, d.UserID).Scan(&v); err != nil {
			e.t.Fatal(err)
		}
		return v
	}
	updatedAt := func(e *rsvEnv, id uuid.UUID) time.Time {
		var at time.Time
		if err := e.db.Super.QueryRow(e.t.Context(), `select updated_at from reservations where public_id = $1`, id).Scan(&at); err != nil {
			e.t.Fatal(err)
		}
		return at
	}

	t.Run("changes and no-ops", func(t *testing.T) {
		e := newRsvEnv(t)
		d := testsupport.SeedDrivers(t, e.db, 1)[0]
		id := e.seedRes(d, "confirmed", rsvAt(time.Hour))
		if _, err := e.db.Super.Exec(t.Context(), `update reservations set updated_at = updated_at - interval '1 hour' where public_id = $1`, id); err != nil {
			t.Fatal(err)
		}
		v2 := secondVehicle(e, d)
		code, body := patch(e, d, id, v2.String())
		if code != http.StatusOK || field(body, "data.vehicle.id") != v2.String() || field(body, "data.vehicle.make") != "Honda" ||
			field(body, "data.status") != "confirmed" {
			t.Fatalf("change = %d %v, want 200 with the new vehicle", code, body)
		}
		changed := updatedAt(e, id)
		if !changed.Equal(rsvNow) {
			t.Errorf("updated_at = %s, want %s", changed, rsvNow)
		}
		e.clk.Set(rsvNow.Add(time.Minute))
		code, body = patch(e, d, id, v2.String())
		if code != http.StatusOK || field(body, "data.vehicle.id") != v2.String() {
			t.Fatalf("same vehicle = %d %v, want 200", code, body)
		}
		if got := updatedAt(e, id); !got.Equal(changed) {
			t.Errorf("same vehicle wrote: updated_at %s -> %s", changed, got)
		}
		testsupport.AssertSlotInvariant(t, e.db.App, e.lotID)
	})

	t.Run("refusals", func(t *testing.T) {
		for _, c := range []struct {
			name   string
			status int
			code   string
			setup  func(e *rsvEnv, d, o testsupport.Driver) (id uuid.UUID, vehicle string)
		}{
			{"pending_payment", 409, "reservation.invalid_state", func(e *rsvEnv, d, _ testsupport.Driver) (uuid.UUID, string) {
				return e.seedRes(d, "pending_payment", rsvAt(time.Hour)), secondVehicle(e, d).String()
			}},
			{"at arrival", 409, "reservation.vehicle_change_closed", func(e *rsvEnv, d, _ testsupport.Driver) (uuid.UUID, string) {
				arrival := rsvAt(time.Minute)
				id := e.seedRes(d, "confirmed", arrival)
				e.clk.Set(arrival)
				return id, secondVehicle(e, d).String()
			}},
			{"other drivers vehicle", 404, "vehicle.not_found", func(e *rsvEnv, d, o testsupport.Driver) (uuid.UUID, string) {
				return e.seedRes(d, "confirmed", rsvAt(time.Hour)), o.VehicleID.String()
			}},
			{"malformed vehicle", 404, "vehicle.not_found", func(e *rsvEnv, d, _ testsupport.Driver) (uuid.UUID, string) {
				return e.seedRes(d, "confirmed", rsvAt(time.Hour)), "abc"
			}},
		} {
			t.Run(c.name, func(t *testing.T) {
				e := newRsvEnv(t)
				ds := testsupport.SeedDrivers(t, e.db, 2)
				id, vehicle := c.setup(e, ds[0], ds[1])
				before := updatedAt(e, id)
				code, body := patch(e, ds[0], id, vehicle)
				if code != c.status || errCode(body) != c.code {
					t.Fatalf("change = %d %v, want %d %s", code, body, c.status, c.code)
				}
				if got := updatedAt(e, id); !got.Equal(before) {
					t.Errorf("refused change wrote: updated_at %s -> %s", before, got)
				}
				testsupport.AssertSlotInvariant(t, e.db.App, e.lotID)
			})
		}
	})
}
