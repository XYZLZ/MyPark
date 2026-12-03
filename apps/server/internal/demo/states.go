package demo

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/secret"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/auth"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/gate"
	gatepg "github.com/XYZLZ/MyPark/apps/server/internal/features/gate/postgres"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/legal"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/vehicles"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database/dbgen"
)

// StatesDeps are the collaborators of SeedStates. Seed.Clock is the injected
// clock the accounts are stamped with.
type StatesDeps struct {
	Tx   database.TxRunnerPort
	Seed auth.SeedDeps
}

// StatesResult is what SeedStates did. Skipped is true when the marker account
// already exists; the ids are then zero.
type StatesResult struct {
	Skipped      bool
	NoShowID     uuid.UUID
	TicketStayID uuid.UUID
}

// Policy values the no-show window is built from (the seeded booking policy):
// the early-arrival and grace minutes, and the payment timeout.
const (
	slot            = 5 * time.Minute
	noShowEarly     = 15 * time.Minute
	noShowGrace     = 20 * time.Minute
	noShowBookedAgo = 3 * time.Hour
	noShowPayWindow = 10 * time.Minute
)

// SeedStates writes the pre-staged demo states in one transaction (plan D4,
// D6, D7): the accounts and their vehicles, the overflow place and its
// attendant, an expired no-show reservation that an admin can still excuse,
// and an active ticket stay that owes a flat RD$400.00. Every time is an
// offset from now, which the caller takes from the injected clock. It skips
// when luis.demo@mypark.test exists.
//
// The ticket car is counted in lot_occupancy but no space is marked occupied:
// the simulator places it later, so the gate count and the map agree. The
// password is stored only as an argon2id hash.
func SeedStates(ctx context.Context, d StatesDeps, lotID int64, now time.Time, password secret.String) (StatesResult, error) {
	var res StatesResult
	err := d.Tx.InTx(ctx, func(ctx context.Context) error {
		tx, err := database.MustTx(ctx)
		if err != nil {
			return err
		}
		q := dbgen.New(tx)
		if _, err := q.GetLiveUserIDByEmail(ctx, auth.NormalizeEmail(NoShowDriver.Email)); err == nil {
			res = StatesResult{Skipped: true}
			return nil
		} else if !errors.Is(err, pgx.ErrNoRows) {
			return fmt.Errorf("demo states: look up the marker account: %w", err)
		}

		owners := map[string]int64{}
		for _, a := range []Account{Driver, NoShowDriver, EventDriver} {
			id, err := seedAccount(ctx, d.Seed, a, password)
			if err != nil {
				return err
			}
			owners[a.Email] = id
		}
		placeID, err := seedPlace(ctx, q, lotID, now)
		if err != nil {
			return err
		}
		if _, err := auth.SeedAttendant(ctx, d.Seed, auth.SeedAttendantInput{
			Email: Attendant.Email, FirstName: Attendant.FirstName, LastName: Attendant.LastName,
			Password: password, PlaceID: placeID,
		}); err != nil {
			return fmt.Errorf("demo states: seed the attendant: %w", err)
		}
		if res.NoShowID, err = seedNoShow(ctx, q, lotID, owners[NoShowDriver.Email], now); err != nil {
			return err
		}
		if res.TicketStayID, err = seedTicketStay(ctx, q, lotID, now); err != nil {
			return err
		}
		return nil
	})
	if err != nil {
		return StatesResult{}, err
	}
	return res, nil
}

// seedAccount creates a driver and its vehicle and returns the user id.
func seedAccount(ctx context.Context, deps auth.SeedDeps, a Account, password secret.String) (int64, error) {
	if _, err := auth.SeedDriver(ctx, deps, auth.SeedDriverInput{
		Email: a.Email, FirstName: a.FirstName, LastName: a.LastName, Password: password,
		TermsVersion: legal.InitialVersion, PrivacyVersion: legal.InitialVersion,
	}); err != nil {
		return 0, fmt.Errorf("demo states: seed driver %q: %w", a.FirstName, err)
	}
	id, isDriver, err := auth.SeedDriverID(ctx, a.Email)
	if err != nil {
		return 0, err
	}
	if !isDriver {
		return 0, fmt.Errorf("demo states: the address of %s is held by an account that is not a driver", a.FirstName)
	}
	if err := vehicles.SeedVehicle(ctx, id, a.Plate, "Toyota", "Corolla", "Gris", deps.Clock.Now()); err != nil {
		return 0, err
	}
	return id, nil
}

func seedPlace(ctx context.Context, q *dbgen.Queries, lotID int64, now time.Time) (int64, error) {
	place, err := q.CreateOverflowPlace(ctx, dbgen.CreateOverflowPlaceParams{
		LotID: lotID, Name: PlaceName, Address: PlaceAddress, Capacity: PlaceCapacity, Active: true,
		Now: pgtype.Timestamptz{Time: now, Valid: true},
	})
	if err != nil {
		return 0, fmt.Errorf("demo states: create the place: %w", err)
	}
	return place.ID, nil
}

func ts(t time.Time) pgtype.Timestamptz { return pgtype.Timestamptz{Time: t, Valid: true} }

// seedNoShow inserts Luis's expired no-show reservation and its succeeded fee
// payment (plan D6) and returns the reservation's public id. The history
// inserts return bigint ids, so the public id is read back (plan F13).
func seedNoShow(ctx context.Context, q *dbgen.Queries, lotID, ownerID int64, now time.Time) (uuid.UUID, error) {
	vs, err := q.ListVehiclesOwned(ctx, ownerID)
	if err != nil || len(vs) != 1 {
		return uuid.Nil, fmt.Errorf("demo states: the no-show driver has %d vehicles (err %v), want 1", len(vs), err)
	}
	tv, err := q.GetTariffVersionAt(ctx, dbgen.GetTariffVersionAtParams{LotID: lotID, At: ts(now)})
	if err != nil {
		return uuid.Nil, fmt.Errorf("demo states: tariff in force: %w", err)
	}
	pv, err := q.GetPolicyVersionAt(ctx, dbgen.GetPolicyVersionAtParams{LotID: lotID, At: ts(now)})
	if err != nil {
		return uuid.Nil, fmt.Errorf("demo states: policy in force: %w", err)
	}
	arrival := now.Truncate(slot).Add(-NoShowArrivalBefore)
	expired := arrival.Add(noShowGrace)
	created := arrival.Add(-noShowBookedAgo)
	nonce := make([]byte, 16)
	if _, err := rand.Read(nonce); err != nil {
		return uuid.Nil, fmt.Errorf("demo states: read the qr nonce: %w", err)
	}
	ids, err := q.InsertHistoryReservations(ctx, dbgen.InsertHistoryReservationsParams{
		LotID: lotID, FeeCents: tv.ReservationFeeCents, TariffVersionID: tv.ID, PolicyVersionID: pv.ID,
		UserIds: []int64{ownerID}, VehicleIds: []int64{vs[0].ID}, ArrivalAts: []pgtype.Timestamptz{ts(arrival)},
		WindowStarts: []pgtype.Timestamptz{ts(arrival.Add(-noShowEarly))}, WindowEnds: []pgtype.Timestamptz{ts(expired)},
		Statuses: []string{"expired_no_show"}, QrNonces: [][]byte{nonce},
		PaymentDueAts: []pgtype.Timestamptz{ts(created.Add(noShowPayWindow))},
		CreatedAts:    []pgtype.Timestamptz{ts(created)}, UpdatedAts: []pgtype.Timestamptz{ts(expired)},
		ConfirmedAts: []pgtype.Timestamptz{ts(created)}, CancelledAts: []pgtype.Timestamptz{{}},
		CancelledBys: []string{""}, RefundReasons: []string{""}, CheckedInAts: []pgtype.Timestamptz{{}},
		CompletedAts: []pgtype.Timestamptz{{}}, ExpiredAts: []pgtype.Timestamptz{ts(expired)},
	})
	if err != nil || len(ids) != 1 {
		return uuid.Nil, fmt.Errorf("demo states: insert the no-show reservation (%d rows): %w", len(ids), err)
	}
	fingerprint := sha256.Sum256([]byte("demo:fee:noshow"))
	paid, err := q.InsertHistoryPayments(ctx, dbgen.InsertHistoryPaymentsParams{
		Kinds: []string{"reservation_fee"}, ReservationIds: []int64{ids[0]}, StayIds: []int64{0},
		UserIds: []int64{ownerID}, Methods: []string{"gateway_sim"}, AmountCents: []int64{tv.ReservationFeeCents},
		Statuses: []string{"succeeded"}, IdempotencyKeys: []string{"demo:fee:noshow"}, ClientKeys: []string{"demo-noshow"},
		RequestFingerprints: [][]byte{fingerprint[:]}, ProviderRefs: []string{"demo:noshow"},
		CardBrands: []string{"visa"}, CardLast4s: []string{"4242"},
		CreatedAts: []pgtype.Timestamptz{ts(created)}, SucceededAts: []pgtype.Timestamptz{ts(created)},
		RefundedAts: []pgtype.Timestamptz{{}},
	})
	if err != nil || len(paid) != 1 {
		return uuid.Nil, fmt.Errorf("demo states: insert the no-show fee payment (%d rows): %w", len(paid), err)
	}
	pub, err := q.GetSeedReservationPublicID(ctx, ids[0])
	if err != nil {
		return uuid.Nil, fmt.Errorf("demo states: read the reservation public id: %w", err)
	}
	return pub, nil
}

// seedTicketStay inserts the active ticket stay that entered TicketEnteredBefore
// before now (plan D7) through the gate repository, and counts it in the lot's
// occupancy. No space is marked occupied. It returns the stay's public id.
func seedTicketStay(ctx context.Context, q *dbgen.Queries, lotID int64, now time.Time) (uuid.UUID, error) {
	entered := now.Add(-TicketEnteredBefore)
	tv, err := q.GetTariffVersionAt(ctx, dbgen.GetTariffVersionAtParams{LotID: lotID, At: ts(entered)})
	if err != nil {
		return uuid.Nil, fmt.Errorf("demo states: tariff in force at the entry: %w", err)
	}
	repo := gatepg.NewRepo()
	if _, err := repo.LockLotOccupancy(ctx, lotID); err != nil {
		return uuid.Nil, err
	}
	id, err := repo.InsertStay(ctx, gate.NewStay{
		LotID: lotID, TicketCodeHash: gate.HashTicketCode(TicketCode), TariffVersionID: tv.ID,
		AcceptedAt: entered, Status: gate.StatusActive, EnteredAt: entered, IssuedChannel: gate.ChannelDevice,
	})
	if err != nil {
		return uuid.Nil, err
	}
	if _, err := repo.BumpOccupancy(ctx, lotID, 1, now); err != nil {
		return uuid.Nil, err
	}
	return id, nil
}
