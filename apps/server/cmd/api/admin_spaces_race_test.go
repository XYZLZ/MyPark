package main

import (
	"fmt"
	"net/http"
	"sync"
	"testing"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/authz"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/capacity"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/errcodes"
	"github.com/XYZLZ/MyPark/apps/server/internal/testsupport"
)

// raceOutcome is one concurrent call's status and error code.
type raceOutcome struct {
	status int
	code   string
}

// together runs both calls at once behind a barrier and returns their answers.
func together(a, b func() raceOutcome) (raceOutcome, raceOutcome) {
	var (
		wg     sync.WaitGroup
		ra, rb raceOutcome
	)
	start := make(chan struct{})
	wg.Go(func() { <-start; ra = a() })
	wg.Go(func() { <-start; rb = b() })
	close(start)
	wg.Wait()
	return ra, rb
}

// Review focus 1: a retire and a booking race at cap-1 (83 of 84). They
// serialize on the lot row: a booking first leaves 84 > 83 and the retire is
// refused; a retire first lowers the cap to 83 and the booking is refused.
// Exactly one succeeds (preflight F22) and the cap is never exceeded.
func TestRetireSpace_SerializesWithBooking(t *testing.T) {
	wins := map[string]int{}
	for i := range 20 {
		t.Run(fmt.Sprint(i), func(t *testing.T) {
			e := newRsvEnv(t)
			admin := e.mint(userSpec{role: authz.RoleAdmin, status: "active"})
			e.fillWindow(83)
			d := testsupport.SeedDrivers(t, e.db, 1)[0]
			tok := e.token(d)

			retire, book := together(
				func() raceOutcome {
					code, body := e.post(admin.token, "/v1/admin/spaces/E100/retire", map[string]any{"reason": "Race retire"})
					return raceOutcome{code, errCode(body)}
				},
				func() raceOutcome {
					code, body := e.post(tok, "/v1/reservations", e.createBody(d, arrival1502))
					return raceOutcome{code, errCode(body)}
				},
			)
			switch {
			case retire.status == http.StatusOK && book.status == http.StatusConflict && book.code == string(errcodes.ReservationCapacityReached):
				wins["retire"]++
			case book.status == http.StatusCreated && retire.status == http.StatusConflict && retire.code == string(errcodes.SpaceRetireOverCap):
				wins["booking"]++
			default:
				t.Fatalf("retire = %+v, booking = %+v; want exactly one to win with the other's 409", retire, book)
			}

			var held, capNow, oos int
			if err := e.db.Super.QueryRow(t.Context(), `
				select (select max(held) from reservation_slot_loads where lot_id = $1),
				       l.capacity,
				       (select count(*) from spaces s where s.lot_id = l.id and s.status = 'out_of_service' and s.retired_at is null)::int
				from lots l where l.id = $1`, e.lotID).Scan(&held, &capNow, &oos); err != nil {
				t.Fatal(err)
			}
			if limit := capacity.Cap(30, capNow-oos); held > limit {
				t.Errorf("held %d > cap %d (capacity %d)", held, limit, capNow)
			}
			testsupport.AssertSlotInvariant(t, e.db.App, e.lotID)
		})
	}
	t.Logf("winners over 20 rounds: %v", wins)
}

// Carry-over (T6): a block retire racing a space create into that block. Both
// take the lot row first, then the block: exactly one wins, and no live space
// ever sits in a retired block.
func TestCreateSpace_RacesBlockRetire(t *testing.T) {
	e := newAdminLotEnv(t)
	n1 := e.levelPublicID("N1")
	wins := map[string]int{}
	for i := range 10 {
		block := e.newBlock(n1, fmt.Sprintf("R%d", i))["id"].(string)
		retire, create := together(
			func() raceOutcome {
				status, resp := e.layoutCall("POST", "/v1/admin/blocks/"+block+"/retire", map[string]any{"reason": layoutReason})
				return raceOutcome{status, errCode(resp)}
			},
			func() raceOutcome {
				status, resp := e.layoutCall("POST", "/v1/admin/spaces", spaceBody(fmt.Sprintf("R%dS", i), block, "standard"))
				return raceOutcome{status, errCode(resp)}
			},
		)
		switch {
		case retire.status == http.StatusOK && create.status == http.StatusConflict && create.code == string(errcodes.BlockRetired):
			wins["retire"]++
		case create.status == http.StatusCreated && retire.status == http.StatusConflict && retire.code == string(errcodes.BlockNotEmpty):
			wins["create"]++
		default:
			t.Fatalf("round %d: retire = %+v, create = %+v; want exactly one to win", i, retire, create)
		}
	}
	var stranded int
	if err := e.db.Super.QueryRow(t.Context(), `
		select count(*) from spaces s join lot_blocks b on b.id = s.block_id
		where s.lot_id = $1 and s.retired_at is null and b.retired_at is not null`, e.lotID).Scan(&stranded); err != nil {
		t.Fatal(err)
	}
	if stranded != 0 {
		t.Errorf("%d live spaces in retired blocks, want 0", stranded)
	}
	if capacity, live := e.liveCapacity(); capacity != live {
		t.Errorf("capacity %d, live spaces %d", capacity, live)
	}
	t.Logf("winners over 10 rounds: %v", wins)
}
