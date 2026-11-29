package main

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http/httptest"
	"testing"

	"github.com/XYZLZ/MyPark/apps/server/internal/features/availability"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/gate"
	notificationspg "github.com/XYZLZ/MyPark/apps/server/internal/features/notifications/postgres"
	paymentspg "github.com/XYZLZ/MyPark/apps/server/internal/features/payments/postgres"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/reservations"
	reservationspg "github.com/XYZLZ/MyPark/apps/server/internal/features/reservations/postgres"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database"
	"github.com/XYZLZ/MyPark/apps/server/internal/testsupport"
)

// spacesFrameEnv is the production handler with the spaces stream open on the
// pilot lot, its opening full frame already read.
type spacesFrameEnv struct {
	*feeEnv
	frames <-chan testsupport.SSEFrame
}

func newSpacesFrameEnv(t *testing.T) *spacesFrameEnv {
	t.Helper()
	fe := newFeeEnv(t, func(d *deps) {
		d.avail = newAvailabilityService(d.pool, d.clock)
		d.hub = availability.NewHub(d.avail, d.timers, d.log)
	})
	se := &streamEnv{deviceEnv: &deviceEnv{apiEnv: fe.apiEnv, lotID: fe.lotID}, publicID: fe.publicID, hub: fe.d.hub}
	srv := httptest.NewServer(se.h)
	t.Cleanup(srv.Close)
	se.base = srv.URL
	se.listen()
	_, frames := se.openOK(se.streamURL("?include=spaces"), nil)
	e := &spacesFrameEnv{feeEnv: fe, frames: frames}
	e.nextFull() // the opening frame
	return e
}

// nextFull returns the next full spaces frame, skipping availability events
// and deltas.
func (e *spacesFrameEnv) nextFull() availability.Layout {
	e.t.Helper()
	for {
		f := testsupport.NextSSE(e.t, e.frames, frameWait)
		if f.Event != "spaces" {
			continue
		}
		var msg availability.SpacesMsg
		if err := json.Unmarshal([]byte(f.Data), &msg); err != nil {
			e.t.Fatalf("spaces frame %q: %v", f.Data, err)
		}
		if msg.Full() {
			return *msg.Layout
		}
	}
}

// reservedE001 reports the reserved flag of E001 in the layout.
func reservedE001(t *testing.T, l availability.Layout) bool {
	t.Helper()
	for _, s := range l.Spaces {
		if s.Code == "E001" {
			return s.Reserved
		}
	}
	t.Fatal("E001 not in the layout")
	return false
}

// A payment inside the hold window assigns E001 and sends a full frame with it
// reserved: the confirm's BumpLot also notifies the layout.
func TestConfirmInWindow_SendsFullFrame(t *testing.T) {
	e := newSpacesFrameEnv(t)
	e.clk.Set(inWindowNow)
	d := testsupport.SeedDrivers(t, e.db, 1)[0]
	id := e.reserve(d, arrival1502)
	e.wantPay(e.token(d), id, "key-frame-0001")
	if !reservedE001(t, e.nextFull()) {
		t.Error("E001 not reserved in the full frame after the confirm")
	}
}

// gateAccess is the reservations side of the gate as the worker builds it.
func (e *spacesFrameEnv) gateAccess() reservations.GateAccess {
	svc := reservations.NewService(reservations.Deps{
		Tx: database.NewTxRunner(e.db.App), Repo: reservationspg.NewRepo(e.db.App), Clock: e.clk,
		Log:  slog.New(slog.NewTextHandler(io.Discard, nil)),
		Fees: paymentspg.NewRepo(e.db.App), Notify: notificationspg.NewNotifier(e.clk),
	})
	return reservations.NewGateAccess(svc)
}

// The void job returns a checked-in reservation to confirmed inside its window:
// it keeps its space (no 23P01 against itself) and clients see it reserved
// again. The check-in before it clears the flag.
func TestRestoreAfterVoid_KeepsSpaceAndNotifies(t *testing.T) {
	e := newSpacesFrameEnv(t)
	e.clk.Set(inWindowNow)
	d := testsupport.SeedDrivers(t, e.db, 1)[0]
	id := e.reserve(d, arrival1502)
	e.wantPay(e.token(d), id, "key-frame-0002")
	if !reservedE001(t, e.nextFull()) {
		t.Fatal("E001 not reserved after the confirm")
	}

	var rid int64
	var nonce []byte
	if err := e.db.Super.QueryRow(t.Context(), `select id, qr_nonce from reservations where public_id = $1`, id).Scan(&rid, &nonce); err != nil {
		t.Fatal(err)
	}
	ga := e.gateAccess()
	tx := database.NewTxRunner(e.db.App)
	var ref gate.ReservationRef
	ref.ID = rid
	copy(ref.Nonce[:], nonce)
	err := tx.InTx(t.Context(), func(ctx context.Context) error {
		entry, err := ga.LockForEntry(ctx, e.lotID, ref)
		if err != nil {
			return err
		}
		if entry.SpaceID == nil {
			t.Error("LockForEntry lost the space id")
		}
		if err := ga.LockSlots(ctx, entry); err != nil {
			return err
		}
		return ga.CheckIn(ctx, entry, e.clk.Now())
	})
	if err != nil {
		t.Fatalf("check in: %v", err)
	}
	if reservedE001(t, e.nextFull()) {
		t.Error("E001 still reserved after the check-in")
	}

	var left string
	err = tx.InTx(t.Context(), func(ctx context.Context) error {
		var err error
		left, err = ga.RestoreAfterVoid(ctx, rid, e.clk.Now())
		return err
	})
	if err != nil || left != "confirmed" {
		t.Fatalf("RestoreAfterVoid = %q, %v; want confirmed", left, err)
	}
	if code, waiting, _ := e.spaceState(id); code != "E001" || waiting {
		t.Errorf("space after the void = %q waiting=%v, want E001 kept", code, waiting)
	}
	if !reservedE001(t, e.nextFull()) {
		t.Error("E001 not reserved again after the void")
	}
	testsupport.AssertSlotInvariant(t, e.db.App, e.lotID)
}
