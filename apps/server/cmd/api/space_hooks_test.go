package main

import (
	"context"
	"errors"
	"net/http"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/authz"
	"github.com/XYZLZ/MyPark/apps/server/internal/testsupport"
)

// spaceCall is one SpaceChanged call, with the committed event rows the hook
// could see when it ran.
type spaceCall struct {
	lotID  int64
	code   string
	events int64
	// remaining is the time left on the hook's context deadline (zero when it has none).
	remaining time.Duration
}

// recordingHook is a SpaceHook double. It counts the committed device events at
// call time, which proves the hook runs after the event transaction.
type recordingHook struct {
	mu    sync.Mutex
	e     *deviceEnv
	err   error
	calls []spaceCall
}

func (h *recordingHook) SpaceChanged(ctx context.Context, lotID int64, code string) error {
	h.mu.Lock()
	defer h.mu.Unlock()
	c := spaceCall{lotID: lotID, code: code}
	if d, ok := ctx.Deadline(); ok {
		c.remaining = time.Until(d)
	}
	if h.e != nil {
		c.events = h.e.eventRows()
	}
	h.calls = append(h.calls, c)
	return h.err
}

func (h *recordingHook) snapshot() []spaceCall {
	h.mu.Lock()
	defer h.mu.Unlock()
	return append([]spaceCall(nil), h.calls...)
}

func TestDeviceEvents_SensorCallsSpaceHookAfterCommit(t *testing.T) {
	hook := &recordingHook{err: errors.New("guard unavailable")}
	e := newDeviceEnv(t, func(d *deps) { d.spaces = hook })
	hook.e = e
	sensor := e.device(authz.DeviceSensorGateway)

	id := uuid.New()
	body := e.eventBody(id, "sensor.space_changed", sensorPayload("E005", false))
	// A hook error must not fail the committed event.
	if rec := e.send(sensor, body); rec.Code != http.StatusOK {
		t.Fatalf("event = %d %s, want 200 despite the hook error", rec.Code, rec.Body)
	}
	calls := hook.snapshot()
	if len(calls) != 1 || calls[0].lotID != e.lotID || calls[0].code != "E005" || calls[0].events != 1 {
		t.Fatalf("calls = %+v, want one (lot, E005) after the event committed", calls)
	}

	// The hook runs detached with a 3 s deadline, so stuck rows cannot hold the device's answer.
	if r := calls[0].remaining; r <= 0 || r > 3*time.Second {
		t.Errorf("hook deadline remaining = %v, want within (0, 3s]", r)
	}

	// A replay answers from the store and must not call the hook again.
	rec := e.send(sensor, body)
	if rec.Code != http.StatusOK || rec.Header().Get("Idempotent-Replayed") != "true" {
		t.Fatalf("replay = %d replayed=%q", rec.Code, rec.Header().Get("Idempotent-Replayed"))
	}
	// A car arriving restarts the debounce: no hook.
	if rec := e.send(sensor, e.eventBody(uuid.New(), "sensor.space_changed", sensorPayload("E006", true))); rec.Code != http.StatusOK {
		t.Fatalf("occupied = %d %s", rec.Code, rec.Body)
	}
	// A rejected code is not an ack.
	if rec := e.send(sensor, e.eventBody(uuid.New(), "sensor.space_changed", sensorPayload("ZZ99", true))); rec.Code != http.StatusOK {
		t.Fatalf("unknown code = %d %s", rec.Code, rec.Body)
	}
	// Only sensor events concern spaces.
	if rec := e.send(sensor, e.eventBody(uuid.New(), "heartbeat", map[string]any{})); rec.Code != http.StatusOK {
		t.Fatalf("heartbeat = %d %s", rec.Code, rec.Body)
	}
	if n := len(hook.snapshot()); n != 1 {
		t.Errorf("hook calls = %d, want still 1 after a replay, an occupied event, a rejected code and a heartbeat", n)
	}
}

// reservationSpace reads the space the reservation holds, as its owner sees it.
func (e *feeEnv) reservationSpace(token, id string) any {
	e.t.Helper()
	rec := e.serve(jsonReq(http.MethodGet, "/v1/reservations/"+id, nil), token)
	if rec.Code != http.StatusOK {
		e.t.Fatalf("get reservation = %d %s", rec.Code, rec.Body)
	}
	return field(decodeBody(e.t, rec), "data.space.code")
}

func (e *feeEnv) adminToken() string {
	return e.mint(userSpec{role: authz.RoleAdmin, status: "active"}).token
}

func TestAdminSpaces_OutOfServiceReassignsAtOnce(t *testing.T) {
	e := newFeeEnv(t)
	d := testsupport.SeedDrivers(t, e.db, 1)[0]
	id, tok := e.reserve(d, arrivalInWindow), e.token(d)
	e.wantPay(tok, id, "key-oos-0001")
	if got := e.reservationSpace(tok, id); got != "E001" {
		t.Fatalf("space after pay = %v, want E001", got)
	}

	rec := e.serve(jsonReq("POST", "/v1/admin/spaces/E001/out-of-service", map[string]any{"reason": "Sensor fault"}), e.adminToken())
	if rec.Code != http.StatusOK {
		t.Fatalf("out of service = %d %s", rec.Code, rec.Body)
	}
	// No Tick ran: the post-commit hook moved the booking.
	if got := e.reservationSpace(tok, id); got != "E002" {
		t.Errorf("space after out of service = %v, want E002 at once", got)
	}
	testsupport.AssertSlotInvariant(t, e.db.App, e.lotID)
}

func TestAdminSpaces_KindChangeReassignsAtOnce(t *testing.T) {
	e := newFeeEnv(t)
	d := testsupport.SeedDrivers(t, e.db, 1)[0]
	id, tok := e.reserve(d, arrivalInWindow), e.token(d)
	e.wantPay(tok, id, "key-kind-0001")
	admin := e.adminToken()

	list := decodeBody(e.t, e.serve(jsonReq("GET", "/v1/admin/spaces?limit=1", nil), admin))
	rows, _ := field(list, "data").([]any)
	block, _ := rows[0].(map[string]any)["block"].(map[string]any)
	rec := e.serve(jsonReq("PATCH", "/v1/admin/spaces/E001", map[string]any{
		"block_id": block["id"], "kind": "accessible", "reason": "Now reserved for accessible use",
	}), admin)
	if rec.Code != http.StatusOK {
		t.Fatalf("kind change = %d %s", rec.Code, rec.Body)
	}
	if got := e.reservationSpace(tok, id); got != "E002" {
		t.Errorf("space after kind change = %v, want E002 (a standard booking leaves an accessible space)", got)
	}
}

// A block-only edit moves nobody: no email and no reassignment audit row. The
// hook still runs but finds no candidate.
func TestAdminSpaces_BlockOnlyEditSendsNothing(t *testing.T) {
	e := newFeeEnv(t)
	d := testsupport.SeedDrivers(t, e.db, 1)[0]
	id, tok := e.reserve(d, arrivalInWindow), e.token(d)
	e.wantPay(tok, id, "key-block-0001")
	var other string
	if err := e.db.Super.QueryRow(e.t.Context(),
		`insert into lot_blocks (level_id, code, name, sort)
		 select level_id, 'Z', 'Bloque Z', 9 from lot_blocks order by id limit 1 returning public_id::text`).Scan(&other); err != nil {
		t.Fatal(err)
	}
	mails := e.count(`select count(*) from outbox_messages where template = 'reservation_space_changed'`)
	audits := e.count(`select count(*) from audit_log where action = 'reservation.space_reassigned'`)

	rec := e.serve(jsonReq("PATCH", "/v1/admin/spaces/E001", map[string]any{
		"block_id": other, "kind": "standard", "reason": "Move to another block",
	}), e.adminToken())
	if rec.Code != http.StatusOK {
		t.Fatalf("block edit = %d %s", rec.Code, rec.Body)
	}
	if got := e.reservationSpace(tok, id); got != "E001" {
		t.Errorf("space = %v, want E001 (unchanged)", got)
	}
	if n := e.count(`select count(*) from outbox_messages where template = 'reservation_space_changed'`); n != mails {
		t.Errorf("space mails = %d, want %d", n, mails)
	}
	if n := e.count(`select count(*) from audit_log where action = 'reservation.space_reassigned'`); n != audits {
		t.Errorf("reassignment audit rows = %d, want %d", n, audits)
	}
}

// The admin change is already committed when the hook fails: still 200.
func TestAdminSpaces_HookErrorStillAnswers200(t *testing.T) {
	hook := &recordingHook{err: errors.New("guard unavailable")}
	e := newFeeEnv(t, func(d *deps) { d.spaces = hook })
	rec := e.serve(jsonReq("POST", "/v1/admin/spaces/E001/out-of-service", map[string]any{"reason": "Sensor fault"}), e.adminToken())
	if rec.Code != http.StatusOK {
		t.Fatalf("out of service = %d %s, want 200", rec.Code, rec.Body)
	}
	if calls := hook.snapshot(); len(calls) != 1 || calls[0].code != "E001" {
		t.Errorf("calls = %+v, want one for E001", calls)
	}
	var status string
	if err := e.db.Super.QueryRow(t.Context(), `select status from spaces where lot_id = $1 and code = 'E001'`, e.lotID).Scan(&status); err != nil || status != "out_of_service" {
		t.Errorf("status = %q (err %v), want out_of_service committed", status, err)
	}
}
