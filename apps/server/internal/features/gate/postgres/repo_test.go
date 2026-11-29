package postgres_test

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/XYZLZ/MyPark/apps/server/internal/features/gate"
	gatepg "github.com/XYZLZ/MyPark/apps/server/internal/features/gate/postgres"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database/dbgen"
	"github.com/XYZLZ/MyPark/apps/server/internal/testsupport"
)

// A reservation stay is inserted with its reservation, found by it within
// the lot only, reopened from voided (voided_at kept) and refreshed.
func TestRepo_ReservationStay(t *testing.T) {
	db := testsupport.NewTestDB(t)
	lotID := testsupport.SeedPilotLot(t, db)
	now := time.Date(2026, 12, 1, 14, 0, 0, 0, time.UTC)
	d := testsupport.SeedDrivers(t, db, 1)
	testsupport.SeedReservations(t, db, lotID, d, now.Add(5*time.Minute), now.Add(-10*time.Minute), now.Add(25*time.Minute), now)
	var rsvID, tariffID int64
	if err := db.App.QueryRow(t.Context(), `select id, tariff_version_id from reservations`).Scan(&rsvID, &tariffID); err != nil {
		t.Fatal(err)
	}
	repo := gatepg.NewRepo()
	tx := database.NewTxRunner(db.App)
	run := func(fn func(ctx context.Context) error) {
		t.Helper()
		if err := tx.InTx(t.Context(), fn); err != nil {
			t.Fatal(err)
		}
	}

	var stayID int64
	run(func(ctx context.Context) error {
		if _, err := repo.ReservationStay(ctx, lotID, rsvID); !errors.Is(err, gate.ErrNotFound) {
			t.Errorf("before insert: %v, want ErrNotFound", err)
		}
		if _, err := repo.InsertStay(ctx, gate.NewStay{LotID: lotID, ReservationID: rsvID, TariffVersionID: tariffID, AcceptedAt: now}); err != nil {
			return err
		}
		s, err := repo.ReservationStayForUpdate(ctx, lotID, rsvID)
		if err != nil {
			return err
		}
		if s.CredentialKind != gate.KindReservation || s.Status != gate.StatusEntryPending || s.ReservationID != rsvID || s.ReservationUserID != d[0].UserID {
			t.Errorf("stay = %+v, want an entry_pending reservation stay of user %d", s, d[0].UserID)
		}
		if _, err := repo.ReservationStay(ctx, lotID+1, rsvID); !errors.Is(err, gate.ErrNotFound) {
			t.Errorf("other lot: %v, want ErrNotFound", err)
		}
		stayID = s.ID
		return repo.RefreshAccepted(ctx, lotID, stayID, now.Add(20*time.Second))
	})

	voidedAt := now.Add(90 * time.Second)
	if _, err := db.App.Exec(t.Context(), `update stays set status = 'voided', voided_at = $2 where id = $1`, stayID, voidedAt); err != nil {
		t.Fatal(err)
	}
	reopenAt := now.Add(3 * time.Minute)
	run(func(ctx context.Context) error {
		if err := repo.RefreshAccepted(ctx, lotID, stayID, reopenAt); err == nil {
			t.Error("RefreshAccepted on a voided stay succeeded")
		}
		return nil
	})
	run(func(ctx context.Context) error { return repo.ReopenReservationStay(ctx, lotID, stayID, reopenAt) })
	run(func(ctx context.Context) error {
		if err := repo.ReopenReservationStay(ctx, lotID, stayID, reopenAt); err == nil {
			t.Error("reopening an entry_pending stay succeeded")
		}
		return nil
	})

	var status string
	var accepted, voided time.Time
	if err := db.App.QueryRow(t.Context(), `select status, accepted_at, voided_at from stays where id = $1`, stayID).Scan(&status, &accepted, &voided); err != nil {
		t.Fatal(err)
	}
	if status != "entry_pending" || !accepted.Equal(reopenAt) || !voided.Equal(voidedAt) {
		t.Errorf("stay = %s accepted %v voided %v; want entry_pending at %v, voided_at kept", status, accepted, voided, reopenAt)
	}
}

// The sensor column follows every sensor event; the public status only
// follows it while the space is in service. The return value reports a
// public status change.
func TestRepo_UpdateSpaceFromSensor(t *testing.T) {
	db := testsupport.NewTestDB(t)
	lotID := testsupport.SeedPilotLot(t, db)
	now := time.Date(2026, 12, 1, 14, 0, 0, 0, time.UTC)
	repo := gatepg.NewRepo()
	tx := database.NewTxRunner(db.App)
	update := func(code, state string, at time.Time) bool {
		t.Helper()
		var changed bool
		if err := tx.InTx(t.Context(), func(ctx context.Context) error {
			var err error
			changed, err = repo.UpdateSpaceFromSensor(ctx, lotID, code, state, at)
			return err
		}); err != nil {
			t.Fatal(err)
		}
		return changed
	}
	read := func(code string) (status string, sensor *string, at *time.Time) {
		t.Helper()
		if err := db.Super.QueryRow(t.Context(),
			`select status, sensor_state, sensor_updated_at from spaces where lot_id = $1 and code = $2`,
			lotID, code).Scan(&status, &sensor, &at); err != nil {
			t.Fatal(err)
		}
		return status, sensor, at
	}

	if !update("E001", "occupied", now) {
		t.Error("free -> occupied: changed = false, want true")
	}
	if update("E001", "occupied", now.Add(time.Minute)) {
		t.Error("repeat: changed = true, want false")
	}
	if _, _, at := read("E001"); at == nil || !at.Equal(now) {
		t.Errorf("repeat moved sensor_updated_at to %v, want %v", at, now)
	}

	if _, err := db.Super.Exec(t.Context(),
		`update spaces set status = 'out_of_service' where lot_id = $1 and code = 'E002'`, lotID); err != nil {
		t.Fatal(err)
	}
	if update("E002", "occupied", now) {
		t.Error("out of service: changed = true, want false")
	}
	if status, sensor, _ := read("E002"); status != "out_of_service" || sensor == nil || *sensor != "occupied" {
		t.Errorf("E002 = %s / %v, want out_of_service / occupied", status, sensor)
	}
	if update("E002", "occupied", now.Add(time.Minute)) {
		t.Error("out of service repeat: changed = true, want false")
	}
}

// A retired space leaves every live count: the availability snapshot, the
// gate's out-of-service count, the booking reads, the sensor total and the
// public space list. Its row stays readable for history (U-8).
func TestCounts_IgnoreRetired(t *testing.T) {
	db := testsupport.NewTestDB(t)
	lotID := testsupport.SeedPilotLot(t, db)
	ctx := t.Context()
	q := dbgen.New(db.App)
	now := time.Date(2026, 12, 1, 14, 0, 0, 0, time.UTC)

	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := db.Super.Exec(ctx, sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	exec(`update spaces set status = 'out_of_service', sensor_state = 'occupied' where lot_id = $1 and code = 'E002'`, lotID)
	exec(`update spaces set status = 'occupied', sensor_state = 'occupied' where lot_id = $1 and code = 'E003'`, lotID)
	exec(`update spaces set status = 'occupied', sensor_state = 'occupied' where lot_id = $1 and code = 'E004'`, lotID)

	type counts struct{ capacity, oosSnapshot, oosGate, oosBooking, oosLock, sensors, listed int }
	read := func() counts {
		t.Helper()
		snap, err := q.GetLotSnapshot(ctx, lotID)
		if err != nil {
			t.Fatal(err)
		}
		gateOOS, err := q.CountOutOfService(ctx, lotID)
		if err != nil {
			t.Fatal(err)
		}
		var pubID uuid.UUID
		if err := db.Super.QueryRow(ctx, `select public_id from lots where id = $1`, lotID).Scan(&pubID); err != nil {
			t.Fatal(err)
		}
		booking, err := q.GetLotForReservation(ctx, pubID)
		if err != nil {
			t.Fatal(err)
		}
		lock, err := q.LockLotForBooking(ctx, pubID)
		if err != nil {
			t.Fatal(err)
		}
		sensors, err := q.CountSensorOccupied(ctx, lotID)
		if err != nil {
			t.Fatal(err)
		}
		states, err := q.ListSpaceLayout(ctx, dbgen.ListSpaceLayoutParams{LotID: lotID, Now: pgtype.Timestamptz{Time: now, Valid: true}})
		if err != nil {
			t.Fatal(err)
		}
		return counts{int(snap.Capacity), int(snap.OutOfService), int(gateOOS), int(booking.OutOfService),
			int(lock.OutOfService), int(sensors), len(states)}
	}

	if got, want := read(), (counts{280, 1, 1, 1, 1, 2, 280}); got != want {
		t.Fatalf("before retire = %+v, want %+v", got, want)
	}

	exec(`update spaces set retired_at = $2 where lot_id = $1 and code in ('E002', 'E003')`, lotID, now)
	if _, err := q.SyncLotCapacity(ctx, dbgen.SyncLotCapacityParams{LotID: lotID, Now: pgtype.Timestamptz{Time: now, Valid: true}}); err != nil {
		t.Fatal(err)
	}
	if got, want := read(), (counts{278, 0, 0, 0, 0, 1, 278}); got != want {
		t.Errorf("after retire = %+v, want %+v", got, want)
	}
	for code, want := range map[string]bool{"E002": false, "E003": false, "E001": true} {
		ok, err := q.SpaceExists(ctx, dbgen.SpaceExistsParams{LotID: lotID, Code: code})
		if err != nil || ok != want {
			t.Errorf("SpaceExists(%s) = %v, %v, want %v", code, ok, err, want)
		}
	}
	// History still resolves the retired row.
	row, err := q.GetSpaceForUpdate(ctx, dbgen.GetSpaceForUpdateParams{LotID: lotID, Code: "E002"})
	if err != nil || !row.RetiredAt.Valid {
		t.Errorf("GetSpaceForUpdate(E002) = %+v, %v, want the retired row", row, err)
	}
}
