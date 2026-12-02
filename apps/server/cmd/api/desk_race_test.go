package main

import (
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"

	"github.com/google/uuid"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/authz"
	"github.com/XYZLZ/MyPark/apps/server/internal/testsupport"
)

// Review Focus 5. One space is left. The test connection holds the lot's
// lot_occupancy row, so a desk admit and a dispenser ticket request both reach
// the occupancy lock and wait for it (the poll through the superuser sees both
// waiting before the release). After the release exactly one of them takes the
// last space and the other is refused as the lot being full, whichever the
// database lets in first.
func TestDeskAdmit_RaceWithDispenserForLastSpace(t *testing.T) {
	e := newDeviceEnv(t)
	a := newStayAdmin(e.apiEnv)
	d := e.device(authz.DeviceDispenser)
	testsupport.FillLot(t, e.db, e.lotID, 279, e.clk.Now())

	hold, err := e.db.App.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = hold.Rollback(t.Context()) }()
	if _, err := hold.Exec(t.Context(), `select 1 from lot_occupancy where lot_id = $1 for update`, e.lotID); err != nil {
		t.Fatal(err)
	}

	body := e.eventBody(uuid.New(), "entry.credential_presented", map[string]any{"kind": "ticket_request"})
	devReq := d.Request(t, deviceEventsPath, body, e.clk.Now())
	deskReq := jsonReq(http.MethodPost, "/v1/admin/desk/tickets", deskBody(nil))

	var (
		wg      sync.WaitGroup
		devRec  *httptest.ResponseRecorder
		deskRec *httptest.ResponseRecorder
	)
	wg.Go(func() { deskRec = e.serve(deskReq, a.p.token) })
	wg.Go(func() { devRec = e.serve(devReq, "") })
	waitBlocked(t, e.db, 2) // both wait for the occupancy row: neither read the counts before the lock
	if err := hold.Commit(t.Context()); err != nil {
		t.Fatal(err)
	}
	wg.Wait()

	deskBodyOut := decodeBody(t, deskRec)
	dev := entryOf(t, devRec)
	deskWon := deskRec.Code == http.StatusCreated
	switch {
	case deskWon && dev.Result == "deny" && dev.Reason == "gate.lot_full":
	case !deskWon && deskRec.Code == http.StatusConflict && errCode(deskBodyOut) == "gate.lot_full" &&
		dev.Result == "open" && dev.StayID != nil && len(dev.TicketCode) == 16:
	default:
		t.Fatalf("desk = %d %v, dispenser = %+v, want exactly one admitted and the other refused as lot_full", deskRec.Code, deskBodyOut, dev)
	}

	desk := e.count(`select count(*) from stays where issued_channel = 'desk'`)
	pending := e.count(`select count(*) from stays where issued_channel = 'device' and status = 'entry_pending'`)
	if desk+pending != 1 || (desk == 1) != deskWon {
		t.Errorf("desk stays %d, pending device stays %d, want exactly one of them (desk won: %v)", desk, pending, deskWon)
	}
	occupied, _ := e.occupancy()
	if occupied+pending > 280 {
		t.Errorf("occupied %d + pending %d is above the capacity 280", occupied, pending)
	}
	if deskWon && occupied != 280 {
		t.Errorf("occupied = %d, want 280 after the desk admit", occupied)
	}
	e.invariant()
}
