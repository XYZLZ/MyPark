package main

import (
	"context"
	"errors"
	"net/http"
	"sync"
	"testing"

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
	h.calls = append(h.calls, spaceCall{lotID: lotID, code: code, events: h.e.eventRows()})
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
	body := e.eventBody(id, "sensor.space_changed", sensorPayload("E005", true))
	// A hook error must not fail the committed event.
	if rec := e.send(sensor, body); rec.Code != http.StatusOK {
		t.Fatalf("event = %d %s, want 200 despite the hook error", rec.Code, rec.Body)
	}
	calls := hook.snapshot()
	if len(calls) != 1 || calls[0].lotID != e.lotID || calls[0].code != "E005" || calls[0].events != 1 {
		t.Fatalf("calls = %+v, want one (lot, E005) after the event committed", calls)
	}

	// A replay answers from the store and must not call the hook again.
	rec := e.send(sensor, body)
	if rec.Code != http.StatusOK || rec.Header().Get("Idempotent-Replayed") != "true" {
		t.Fatalf("replay = %d replayed=%q", rec.Code, rec.Header().Get("Idempotent-Replayed"))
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
		t.Errorf("hook calls = %d, want still 1 after a replay, a rejected code and a heartbeat", n)
	}
}

// reservedOn reads the space the reservation holds, as its owner sees it.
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
