// Package postgres is the PostgreSQL adapter of the reservations feature.
package postgres

import (
	"context"
	"errors"
	"fmt"
	"strconv"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/XYZLZ/MyPark/apps/server/internal/features/gate"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/reservations"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database/dbgen"
)

// activeKey is the partial unique index of one active reservation per driver.
const activeKey = "reservations_user_active_key"

// txLimits bounds one driver-API transaction (M3B-55): a timeout rolls back
// and answers 500, so nothing is stored.
const txLimits = `select set_config('statement_timeout', '2s', true), set_config('lock_timeout', '1s', true)`

// Repo implements reservations.Repo over dbgen. It works inside the
// transaction carried by the context, or on the pool when there is none.
type Repo struct{ pool *pgxpool.Pool }

var _ reservations.Repo = (*Repo)(nil)

// NewRepo returns a Repo over pool.
func NewRepo(pool *pgxpool.Pool) *Repo { return &Repo{pool: pool} }

func (r *Repo) q(ctx context.Context) *dbgen.Queries {
	return dbgen.New(database.Conn(ctx, r.pool))
}

func ts(t time.Time) pgtype.Timestamptz { return pgtype.Timestamptz{Time: t, Valid: true} }

func ints(in []int32) []int {
	out := make([]int, len(in))
	for i, v := range in {
		out[i] = int(v)
	}
	return out
}

// SetTxLimits implements reservations.Repo.
func (r *Repo) SetTxLimits(ctx context.Context) error {
	tx, err := database.MustTx(ctx)
	if err != nil {
		return fmt.Errorf("reservations: transaction limits: %w", err)
	}
	if _, err := tx.Exec(ctx, txLimits); err != nil {
		return fmt.Errorf("reservations: set transaction limits: %w", err)
	}
	return nil
}

// LotForReservation implements reservations.Repo.
func (r *Repo) LotForReservation(ctx context.Context, lotPublicID uuid.UUID) (reservations.Lot, error) {
	row, err := r.q(ctx).GetLotForReservation(ctx, lotPublicID)
	if errors.Is(err, pgx.ErrNoRows) {
		return reservations.Lot{}, reservations.ErrNotFound
	}
	if err != nil {
		return reservations.Lot{}, fmt.Errorf("reservations: read lot: %w", err)
	}
	return reservations.Lot{
		ID: row.ID, PublicID: row.PublicID, Closed: row.Status == "closed",
		Capacity: int(row.Capacity), OutOfService: int(row.OutOfService),
	}, nil
}

// LockLotForBooking implements reservations.Repo.
func (r *Repo) LockLotForBooking(ctx context.Context, lotPublicID uuid.UUID) (reservations.Lot, error) {
	row, err := r.q(ctx).LockLotForBooking(ctx, lotPublicID)
	if errors.Is(err, pgx.ErrNoRows) {
		return reservations.Lot{}, reservations.ErrNotFound
	}
	if err != nil {
		return reservations.Lot{}, fmt.Errorf("reservations: lock lot: %w", err)
	}
	return reservations.Lot{
		ID: row.ID, PublicID: row.PublicID, Closed: row.Status == "closed",
		Capacity: int(row.Capacity), OutOfService: int(row.OutOfService),
	}, nil
}

// ClosureOverlaps implements reservations.Repo.
func (r *Repo) ClosureOverlaps(ctx context.Context, lotID int64, w reservations.Window) (bool, error) {
	ok, err := r.q(ctx).ClosureOverlaps(ctx, dbgen.ClosureOverlapsParams{LotID: lotID, WindowStart: ts(w.Start), WindowEnd: ts(w.End)})
	if err != nil {
		return false, fmt.Errorf("reservations: read closures of lot %d: %w", lotID, err)
	}
	return ok, nil
}

// OverlappingLive implements reservations.Repo.
func (r *Repo) OverlappingLive(ctx context.Context, lotID int64, start time.Time, end *time.Time) ([]int64, error) {
	var upper pgtype.Timestamptz
	if end != nil {
		upper = ts(*end)
	}
	ids, err := r.q(ctx).ListOverlappingLive(ctx, dbgen.ListOverlappingLiveParams{LotID: lotID, PeriodStart: ts(start), PeriodEnd: upper})
	if err != nil {
		return nil, fmt.Errorf("reservations: list reservations overlapping a closure of lot %d: %w", lotID, err)
	}
	return ids, nil
}

// SetClosureRefundReason implements reservations.Repo.
func (r *Repo) SetClosureRefundReason(ctx context.Context, id int64, now time.Time) error {
	n, err := r.q(ctx).SetClosureRefundReason(ctx, dbgen.SetClosureRefundReasonParams{ID: id, Now: ts(now)})
	if err != nil {
		return fmt.Errorf("reservations: set closure refund reason of %d: %w", id, err)
	}
	if n != 1 {
		return fmt.Errorf("reservations: set closure refund reason of %d: not a closure cancel without a reason", id)
	}
	return nil
}

// PolicyAt implements reservations.Repo.
func (r *Repo) PolicyAt(ctx context.Context, lotID int64, now time.Time) (reservations.Policy, error) {
	p, err := r.q(ctx).GetPolicyVersionAt(ctx, dbgen.GetPolicyVersionAtParams{LotID: lotID, At: ts(now)})
	if errors.Is(err, pgx.ErrNoRows) {
		return reservations.Policy{}, reservations.ErrNoPolicy
	}
	if err != nil {
		return reservations.Policy{}, fmt.Errorf("reservations: read policy: %w", err)
	}
	return reservations.Policy{
		VersionID:          p.ID,
		MaxReservablePct:   int(p.MaxReservablePct),
		BookingHorizonDays: int(p.BookingHorizonDays),
		ArrivalGraceMin:    int(p.ArrivalGraceMin),
		EarlyArrivalMin:    int(p.EarlyArrivalMin),
		PaymentTimeoutMin:  int(p.PaymentTimeoutMin),
		MaxActivePerUser:   int(p.MaxActivePerUser),
		SlotMin:            int(p.SlotMin),
		NoShowThreshold:    int(p.NoshowBlockThreshold),
		NoShowWindowDays:   int(p.NoshowWindowDays),
		NoShowBlockDays:    int(p.NoshowBlockDays),
	}, nil
}

// VehicleForShare implements reservations.Repo.
func (r *Repo) VehicleForShare(ctx context.Context, userID int64, vehiclePublicID uuid.UUID) (reservations.VehicleRef, error) {
	v, err := r.q(ctx).GetVehicleForShare(ctx, dbgen.GetVehicleForShareParams{PublicID: vehiclePublicID, UserID: userID})
	if errors.Is(err, pgx.ErrNoRows) {
		return reservations.VehicleRef{}, reservations.ErrNotFound
	}
	if err != nil {
		return reservations.VehicleRef{}, fmt.Errorf("reservations: read vehicle: %w", err)
	}
	return reservations.VehicleRef{
		ID: v.ID, PublicID: v.PublicID, PlateDisplay: v.PlateDisplay, Make: v.Make, Model: v.Model, Color: v.Color,
	}, nil
}

// BlockedUntil implements reservations.Repo.
func (r *Repo) BlockedUntil(ctx context.Context, userID int64) (time.Time, error) {
	t, err := r.q(ctx).GetReservationBlockedUntil(ctx, userID)
	if err != nil {
		return time.Time{}, fmt.Errorf("reservations: read block: %w", err)
	}
	if !t.Valid {
		return time.Time{}, nil
	}
	return t.Time, nil
}

// HasActive implements reservations.Repo.
func (r *Repo) HasActive(ctx context.Context, userID int64) (bool, error) {
	ok, err := r.q(ctx).HasActiveReservation(ctx, userID)
	if err != nil {
		return false, fmt.Errorf("reservations: check active: %w", err)
	}
	return ok, nil
}

// LockUserForBooking implements reservations.Repo.
func (r *Repo) LockUserForBooking(ctx context.Context, userID int64) (reservations.BookingUser, error) {
	row, err := r.q(ctx).LockUserForBooking(ctx, userID)
	if errors.Is(err, pgx.ErrNoRows) {
		return reservations.BookingUser{}, reservations.ErrNotFound
	}
	if err != nil {
		return reservations.BookingUser{}, fmt.Errorf("reservations: lock user: %w", err)
	}
	return reservations.BookingUser{Status: row.Status, Deleted: row.DeletedAt.Valid}, nil
}

// LiveOfUser implements reservations.Repo.
func (r *Repo) LiveOfUser(ctx context.Context, userID int64) (reservations.ApplyRow, error) {
	row, err := r.q(ctx).GetLiveReservationOfUser(ctx, userID)
	if errors.Is(err, pgx.ErrNoRows) {
		return reservations.ApplyRow{}, reservations.ErrNotFound
	}
	if err != nil {
		return reservations.ApplyRow{}, fmt.Errorf("reservations: read live reservation of user: %w", err)
	}
	return applyRow(row.ID, row.PublicID, row.UserID, row.LotID, row.Status, row.WindowStart, row.WindowEnd), nil
}

// Insert implements reservations.Repo.
func (r *Repo) Insert(ctx context.Context, n reservations.NewReservation) (reservations.Row, error) {
	row, err := r.q(ctx).InsertReservation(ctx, dbgen.InsertReservationParams{
		UserID: n.UserID, VehicleID: n.VehicleID, LotID: n.LotID,
		ArrivalAt: ts(n.Arrival), WindowStart: ts(n.Window.Start), WindowEnd: ts(n.Window.End),
		FeeCents: n.FeeCents, TariffVersionID: n.TariffVersionID, PolicyVersionID: n.PolicyVersionID,
		PaymentDueAt: ts(n.PaymentDueAt), Now: ts(n.Now), AccessibleRequested: n.Accessible,
	})
	if pgErr, ok := errors.AsType[*pgconn.PgError](err); ok && pgErr.Code == "23505" && pgErr.ConstraintName == activeKey {
		return reservations.Row{}, reservations.ErrActiveExists
	}
	if err != nil {
		return reservations.Row{}, fmt.Errorf("reservations: insert: %w", err)
	}
	return reservations.Row{
		ID: row.ID, PublicID: row.PublicID, Arrival: row.ArrivalAt.Time.UTC(),
		Status: reservations.Status(row.Status), FeeCents: row.FeeCents,
		PaymentDueAt: row.PaymentDueAt.Time.UTC(), CreatedAt: row.CreatedAt.Time.UTC(),
	}, nil
}

// EnsureAndLockSlots implements reservations.Repo.
func (r *Repo) EnsureAndLockSlots(ctx context.Context, lotID int64, w reservations.Window) ([]int, error) {
	q := r.q(ctx)
	err := q.EnsureSlotLoads(ctx, dbgen.EnsureSlotLoadsParams{
		LotID: lotID, WindowStart: ts(w.Start), WindowLast: ts(w.End.Add(-5 * time.Minute)),
	})
	if err != nil {
		return nil, fmt.Errorf("reservations: ensure slot loads: %w", err)
	}
	held, err := q.LockSlotLoads(ctx, dbgen.LockSlotLoadsParams{LotID: lotID, WindowStart: ts(w.Start), WindowEnd: ts(w.End)})
	if err != nil {
		return nil, fmt.Errorf("reservations: lock slot loads: %w", err)
	}
	return ints(held), nil
}

// AccessibleShortfall implements reservations.Repo.
func (r *Repo) AccessibleShortfall(ctx context.Context, lotID, reservationID int64, w reservations.Window, now time.Time) (int, error) {
	free, err := r.q(ctx).CountAccessibleFree(ctx, dbgen.CountAccessibleFreeParams{
		LotID: lotID, ReservationID: reservationID, WindowStart: ts(w.Start), WindowEnd: ts(w.End), Now: ts(now),
	})
	if err != nil {
		return 0, fmt.Errorf("reservations: count free accessible spaces: %w", err)
	}
	return int(free), nil
}

// IncSlots implements reservations.Repo.
func (r *Repo) IncSlots(ctx context.Context, lotID int64, w reservations.Window) error {
	err := r.q(ctx).IncSlotLoads(ctx, dbgen.IncSlotLoadsParams{LotID: lotID, WindowStart: ts(w.Start), WindowEnd: ts(w.End)})
	if err != nil {
		return fmt.Errorf("reservations: increment slot loads: %w", err)
	}
	return nil
}

// DecSlots implements reservations.Repo.
func (r *Repo) DecSlots(ctx context.Context, lotID int64, w reservations.Window) error {
	err := r.q(ctx).DecSlotLoads(ctx, dbgen.DecSlotLoadsParams{LotID: lotID, WindowStart: ts(w.Start), WindowEnd: ts(w.End)})
	if err != nil {
		return fmt.Errorf("reservations: decrement slot loads: %w", err)
	}
	return nil
}

// SlotLoads implements reservations.Repo.
func (r *Repo) SlotLoads(ctx context.Context, lotID int64, w reservations.Window) ([]int, error) {
	held, err := r.q(ctx).ReadSlotLoads(ctx, dbgen.ReadSlotLoadsParams{LotID: lotID, WindowStart: ts(w.Start), WindowEnd: ts(w.End)})
	if err != nil {
		return nil, fmt.Errorf("reservations: read slot loads: %w", err)
	}
	return ints(held), nil
}

// record maps the joined row every read query returns. The three generated
// row types have identical fields, so callers convert to one of them.
func record(r dbgen.GetReservationForUserRow) reservations.Record {
	opt := func(t pgtype.Timestamptz) *time.Time {
		if !t.Valid {
			return nil
		}
		u := t.Time.UTC()
		return &u
	}
	optText := func(t pgtype.Text) *string {
		if !t.Valid {
			return nil
		}
		return &t.String
	}
	var space *reservations.SpaceRef
	if r.SpaceCode.Valid {
		space = &reservations.SpaceRef{
			Code: r.SpaceCode.String, Kind: r.SpaceKind.String,
			Level: reservations.NameRef{Code: r.LevelCode.String, Name: r.LevelName.String},
			Block: reservations.NameRef{Code: r.BlockCode.String, Name: r.BlockName.String},
		}
	}
	return reservations.Record{
		RowID: r.ID, VehicleID: r.VehicleID,
		View: reservations.View{
			ID: r.PublicID, LotID: r.LotPublicID,
			Vehicle: reservations.VehicleRef{
				ID: r.VehicleID, PublicID: r.VehiclePublicID, PlateDisplay: r.PlateDisplay,
				Make: r.Make, Model: r.Model, Color: r.Color,
			},
			ArrivalAt: r.ArrivalAt.Time.UTC(),
			Window:    reservations.Window{Start: r.WindowStart.Time.UTC(), End: r.WindowEnd.Time.UTC()},
			Status:    reservations.Status(r.Status), FeeCents: r.FeeCents,
			PaymentDueAt: r.PaymentDueAt.Time.UTC(), CreatedAt: r.CreatedAt.Time.UTC(),
			Accessible: r.AccessibleRequested, Space: space,
			ConfirmedAt: opt(r.ConfirmedAt), CancelledAt: opt(r.CancelledAt), CancelledBy: optText(r.CancelledBy),
			RefundReason: optText(r.RefundReason), CheckedInAt: opt(r.CheckedInAt),
			CompletedAt: opt(r.CompletedAt), ExpiredAt: opt(r.ExpiredAt),
		},
	}
}

// Get implements reservations.Repo.
func (r *Repo) Get(ctx context.Context, userID int64, id uuid.UUID) (reservations.Record, error) {
	row, err := r.q(ctx).GetReservationForUser(ctx, dbgen.GetReservationForUserParams{PublicID: id, UserID: userID})
	if errors.Is(err, pgx.ErrNoRows) {
		return reservations.Record{}, reservations.ErrNotFound
	}
	if err != nil {
		return reservations.Record{}, fmt.Errorf("reservations: read reservation: %w", err)
	}
	return record(row), nil
}

// Lock implements reservations.Repo.
func (r *Repo) Lock(ctx context.Context, userID int64, id uuid.UUID) (reservations.Record, error) {
	row, err := r.q(ctx).LockReservationForUser(ctx, dbgen.LockReservationForUserParams{PublicID: id, UserID: userID})
	if errors.Is(err, pgx.ErrNoRows) {
		return reservations.Record{}, reservations.ErrNotFound
	}
	if err != nil {
		return reservations.Record{}, fmt.Errorf("reservations: lock reservation: %w", err)
	}
	return record(dbgen.GetReservationForUserRow(row)), nil
}

// List implements reservations.Repo.
func (r *Repo) List(ctx context.Context, userID int64, f reservations.ListFilter) ([]reservations.Record, error) {
	p := dbgen.ListReservationsForUserParams{UserID: userID, Scope: f.Scope, RowLimit: int32(f.Limit)}
	if f.After != nil {
		p.HasCursor, p.CursorArrival, p.CursorPublicID = true, ts(f.After.ArrivalAt), f.After.PublicID
	}
	rows, err := r.q(ctx).ListReservationsForUser(ctx, p)
	if err != nil {
		return nil, fmt.Errorf("reservations: list reservations: %w", err)
	}
	out := make([]reservations.Record, len(rows))
	for i, row := range rows {
		out[i] = record(dbgen.GetReservationForUserRow(row))
	}
	return out, nil
}

// SetVehicle implements reservations.Repo.
func (r *Repo) SetVehicle(ctx context.Context, id, vehicleID int64, now time.Time) error {
	if err := r.q(ctx).SetReservationVehicle(ctx, dbgen.SetReservationVehicleParams{ID: id, VehicleID: vehicleID, Now: ts(now)}); err != nil {
		return fmt.Errorf("reservations: change vehicle: %w", err)
	}
	return nil
}

// withSpaceState adds the space columns of D1 to an apply row.
func withSpaceState(out reservations.ApplyRow, accessible bool, space pgtype.Int8, assignedAt, waitingSince pgtype.Timestamptz) reservations.ApplyRow {
	out.Accessible = accessible
	if space.Valid {
		out.SpaceID = &space.Int64
	}
	out.SpaceAssignedAt, out.SpaceWaitingSince = optTime(assignedAt), optTime(waitingSince)
	return out
}

func applyRow(id int64, pub uuid.UUID, userID, lotID int64, status string, start, end pgtype.Timestamptz) reservations.ApplyRow {
	return reservations.ApplyRow{
		ID: id, PublicID: pub, UserID: userID, LotID: lotID, Status: reservations.Status(status),
		Window: reservations.Window{Start: start.Time.UTC(), End: end.Time.UTC()},
	}
}

// ForApply implements reservations.Repo.
func (r *Repo) ForApply(ctx context.Context, id int64) (reservations.ApplyRow, error) {
	row, err := r.q(ctx).GetReservationForApply(ctx, id)
	if errors.Is(err, pgx.ErrNoRows) {
		return reservations.ApplyRow{}, reservations.ErrNotFound
	}
	if err != nil {
		return reservations.ApplyRow{}, fmt.Errorf("reservations: read reservation %d: %w", id, err)
	}
	return withSpaceState(applyRow(row.ID, row.PublicID, row.UserID, row.LotID, row.Status, row.WindowStart, row.WindowEnd),
		row.AccessibleRequested, row.SpaceID, row.SpaceAssignedAt, row.SpaceWaitingSince), nil
}

// LockForApply implements reservations.Repo.
func (r *Repo) LockForApply(ctx context.Context, id int64) (reservations.ApplyRow, error) {
	row, err := r.q(ctx).LockReservationForApply(ctx, id)
	if errors.Is(err, pgx.ErrNoRows) {
		return reservations.ApplyRow{}, reservations.ErrNotFound
	}
	if err != nil {
		return reservations.ApplyRow{}, fmt.Errorf("reservations: lock reservation %d: %w", id, err)
	}
	out := withSpaceState(applyRow(row.ID, row.PublicID, row.UserID, row.LotID, row.Status, row.WindowStart, row.WindowEnd),
		row.AccessibleRequested, row.SpaceID, row.SpaceAssignedAt, row.SpaceWaitingSince)
	out.ArrivalAt, out.FeeCents, out.PlateDisplay = row.ArrivalAt.Time.UTC(), row.FeeCents, row.PlateDisplay
	out.CancelledBy, out.RefundReason = row.CancelledBy.String, row.RefundReason.String
	return out, nil
}

// InLot implements reservations.Repo.
func (r *Repo) InLot(ctx context.Context, lotID int64, id uuid.UUID) (reservations.ApplyRow, error) {
	row, err := r.q(ctx).GetReservationInLot(ctx, dbgen.GetReservationInLotParams{LotID: lotID, PublicID: id})
	if errors.Is(err, pgx.ErrNoRows) {
		return reservations.ApplyRow{}, reservations.ErrNotFound
	}
	if err != nil {
		return reservations.ApplyRow{}, fmt.Errorf("reservations: read reservation %s: %w", id, err)
	}
	return applyRow(row.ID, row.PublicID, row.UserID, row.LotID, row.Status, row.WindowStart, row.WindowEnd), nil
}

// LockInLot implements reservations.Repo.
func (r *Repo) LockInLot(ctx context.Context, lotID int64, id uuid.UUID) (reservations.ApplyRow, error) {
	row, err := r.q(ctx).LockReservationInLot(ctx, dbgen.LockReservationInLotParams{LotID: lotID, PublicID: id})
	if errors.Is(err, pgx.ErrNoRows) {
		return reservations.ApplyRow{}, reservations.ErrNotFound
	}
	if err != nil {
		return reservations.ApplyRow{}, fmt.Errorf("reservations: lock reservation %s: %w", id, err)
	}
	out := applyRow(row.ID, row.PublicID, row.UserID, row.LotID, row.Status, row.WindowStart, row.WindowEnd)
	out.ArrivalAt, out.FeeCents, out.PlateDisplay = row.ArrivalAt.Time.UTC(), row.FeeCents, row.PlateDisplay
	out.CancelledBy, out.RefundReason = row.CancelledBy.String, row.RefundReason.String
	return out, nil
}

// Confirm implements reservations.Repo.
func (r *Repo) Confirm(ctx context.Context, id int64, nonce [16]byte, now time.Time, space *int64, waitingSince *time.Time) error {
	arg := dbgen.ConfirmReservationParams{ID: id, QrNonce: nonce[:], Now: ts(now)}
	if space != nil {
		arg.SpaceID = pgtype.Int8{Int64: *space, Valid: true}
	}
	if waitingSince != nil {
		arg.WaitingSince = ts(*waitingSince)
	}
	n, err := r.q(ctx).ConfirmReservation(ctx, arg)
	if err != nil {
		return fmt.Errorf("reservations: confirm %d: %w", id, err)
	}
	if n != 1 {
		return fmt.Errorf("reservations: confirm %d: not pending_payment", id)
	}
	return nil
}

// ExpireUnpaidLate implements reservations.Repo.
func (r *Repo) ExpireUnpaidLate(ctx context.Context, id int64, refundReason string, now time.Time) error {
	n, err := r.q(ctx).ExpireReservationLate(ctx, dbgen.ExpireReservationLateParams{
		ID: id, RefundReason: pgtype.Text{String: refundReason, Valid: refundReason != ""}, Now: ts(now),
	})
	if err != nil {
		return fmt.Errorf("reservations: expire %d: %w", id, err)
	}
	if n != 1 {
		return fmt.Errorf("reservations: expire %d: not pending_payment", id)
	}
	return nil
}

// QRData implements reservations.Repo.
func (r *Repo) QRData(ctx context.Context, userID int64, id uuid.UUID) (reservations.QRData, error) {
	row, err := r.q(ctx).GetReservationQR(ctx, dbgen.GetReservationQRParams{PublicID: id, UserID: userID})
	if errors.Is(err, pgx.ErrNoRows) {
		return reservations.QRData{}, reservations.ErrNotFound
	}
	if err != nil {
		return reservations.QRData{}, fmt.Errorf("reservations: read qr data: %w", err)
	}
	return reservations.QRData{
		PublicID: row.PublicID, Status: reservations.Status(row.Status), Nonce: row.QrNonce,
		Window: reservations.Window{Start: row.WindowStart.Time.UTC(), End: row.WindowEnd.Time.UTC()},
	}, nil
}

// LockLot implements reservations.Repo.
func (r *Repo) LockLot(ctx context.Context, lotID int64) error {
	if _, err := r.q(ctx).LockLotOccupancy(ctx, lotID); err != nil {
		return fmt.Errorf("reservations: lock lot %d: %w", lotID, err)
	}
	return nil
}

// BumpLot implements reservations.Repo.
func (r *Repo) BumpLot(ctx context.Context, lotID int64, now time.Time) error {
	q := r.q(ctx)
	version, err := q.BumpOccupancy(ctx, dbgen.BumpOccupancyParams{LotID: lotID, Delta: 0, Now: ts(now)})
	if err != nil {
		return fmt.Errorf("reservations: bump lot %d: %w", lotID, err)
	}
	if err := q.NotifyLotChanged(ctx, dbgen.NotifyLotChangedParams{LotID: lotID, Version: version}); err != nil {
		return fmt.Errorf("reservations: notify lot %d: %w", lotID, err)
	}
	return r.NotifyReserved(ctx, lotID)
}

// NotifyReserved implements reservations.Repo: a full spaces frame on commit,
// because the reserved flag of a space changed (a delta carries no such flag).
func (r *Repo) NotifyReserved(ctx context.Context, lotID int64) error {
	if err := r.q(ctx).NotifyLayoutChanged(ctx, strconv.FormatInt(lotID, 10)); err != nil {
		return fmt.Errorf("reservations: notify layout of lot %d: %w", lotID, err)
	}
	return nil
}

// UserContact implements reservations.Repo. A deleted or missing user has no
// contact (ok false), which is not an error.
func (r *Repo) UserContact(ctx context.Context, userID int64) (reservations.Contact, bool, error) {
	u, err := r.q(ctx).GetReservationContact(ctx, userID)
	if errors.Is(err, pgx.ErrNoRows) {
		return reservations.Contact{}, false, nil
	}
	if err != nil {
		return reservations.Contact{}, false, fmt.Errorf("reservations: read user %d: %w", userID, err)
	}
	if u.Deleted {
		return reservations.Contact{}, false, nil
	}
	return reservations.Contact{Email: u.Email, Locale: u.Locale}, true, nil
}

// Cancel implements reservations.Repo.
func (r *Repo) Cancel(ctx context.Context, id int64, cancelledBy, refundReason string, now time.Time) error {
	n, err := r.q(ctx).CancelReservation(ctx, dbgen.CancelReservationParams{
		ID: id, CancelledBy: pgtype.Text{String: cancelledBy, Valid: true}, Now: ts(now),
		RefundReason: pgtype.Text{String: refundReason, Valid: refundReason != ""},
	})
	if err != nil {
		return fmt.Errorf("reservations: cancel %d: %w", id, err)
	}
	if n != 1 {
		return fmt.Errorf("reservations: cancel %d: not pending_payment or confirmed", id)
	}
	return nil
}

// ForQR implements reservations.Repo.
func (r *Repo) ForQR(ctx context.Context, lotID int64, publicID uuid.UUID) (reservations.EntryRow, error) {
	row, err := r.q(ctx).GetReservationForQR(ctx, dbgen.GetReservationForQRParams{LotID: lotID, PublicID: publicID})
	if errors.Is(err, pgx.ErrNoRows) {
		return reservations.EntryRow{}, reservations.ErrNotFound
	}
	if err != nil {
		return reservations.EntryRow{}, fmt.Errorf("reservations: read reservation for qr: %w", err)
	}
	return reservations.EntryRow{ID: row.ID, PublicID: row.PublicID, LotID: lotID, Nonce: row.QrNonce}, nil
}

// LockForEntry implements reservations.Repo.
func (r *Repo) LockForEntry(ctx context.Context, lotID, id int64) (reservations.EntryRow, error) {
	row, err := r.q(ctx).LockReservationForEntry(ctx, dbgen.LockReservationForEntryParams{LotID: lotID, ID: id})
	if errors.Is(err, pgx.ErrNoRows) {
		return reservations.EntryRow{}, reservations.ErrNotFound
	}
	if err != nil {
		return reservations.EntryRow{}, fmt.Errorf("reservations: lock reservation %d for entry: %w", id, err)
	}
	return reservations.EntryRow{
		ID: row.ID, UserID: row.UserID, LotID: lotID, TariffVersionID: row.TariffVersionID, PublicID: row.PublicID,
		Status: reservations.Status(row.Status), Nonce: row.QrNonce,
		SpaceID: optInt8(row.SpaceID),
		Window:  reservations.Window{Start: row.WindowStart.Time.UTC(), End: row.WindowEnd.Time.UTC()},
	}, nil
}

// CheckIn implements reservations.Repo.
func (r *Repo) CheckIn(ctx context.Context, id int64, now time.Time) error {
	n, err := r.q(ctx).CheckInReservation(ctx, dbgen.CheckInReservationParams{ID: id, Now: ts(now)})
	if err != nil {
		return fmt.Errorf("reservations: check in %d: %w", id, err)
	}
	if n != 1 {
		return fmt.Errorf("reservations: check in %d: not confirmed", id)
	}
	return nil
}

// Complete implements reservations.Repo.
func (r *Repo) Complete(ctx context.Context, id int64, now time.Time) error {
	n, err := r.q(ctx).CompleteReservation(ctx, dbgen.CompleteReservationParams{ID: id, Now: ts(now)})
	if err != nil {
		return fmt.Errorf("reservations: complete %d: %w", id, err)
	}
	if n != 1 {
		return fmt.Errorf("reservations: complete %d: not checked_in", id)
	}
	return nil
}

// UndoCheckIn implements reservations.Repo.
func (r *Repo) UndoCheckIn(ctx context.Context, id int64, now time.Time) error {
	n, err := r.q(ctx).UndoCheckIn(ctx, dbgen.UndoCheckInParams{ID: id, Now: ts(now)})
	if err != nil {
		return fmt.Errorf("reservations: undo check in %d: %w", id, err)
	}
	if n != 1 {
		return fmt.Errorf("reservations: undo check in %d: not checked_in", id)
	}
	return nil
}

// dueRow maps a locked expiry candidate.
func dueRow(id int64, pub uuid.UUID, userID, lotID int64, status string, policyID int64, start, end, arrival pgtype.Timestamptz, fee int64) reservations.ApplyRow {
	out := applyRow(id, pub, userID, lotID, status, start, end)
	out.PolicyVersionID, out.ArrivalAt, out.FeeCents = policyID, arrival.Time.UTC(), fee
	return out
}

// ListDueUnpaid implements reservations.Repo.
func (r *Repo) ListDueUnpaid(ctx context.Context, now time.Time, afterID int64, limit int) ([]int64, error) {
	ids, err := r.q(ctx).ListDueUnpaid(ctx, dbgen.ListDueUnpaidParams{Now: ts(now), AfterID: afterID, RowLimit: int32(limit)})
	if err != nil {
		return nil, fmt.Errorf("reservations: list due unpaid: %w", err)
	}
	return ids, nil
}

// LockDueUnpaid implements reservations.Repo.
func (r *Repo) LockDueUnpaid(ctx context.Context, id int64, now time.Time) (reservations.ApplyRow, bool, error) {
	row, err := r.q(ctx).LockDueUnpaid(ctx, dbgen.LockDueUnpaidParams{ID: id, Now: ts(now)})
	if errors.Is(err, pgx.ErrNoRows) {
		return reservations.ApplyRow{}, false, nil
	}
	if err != nil {
		return reservations.ApplyRow{}, false, fmt.Errorf("reservations: lock due unpaid %d: %w", id, err)
	}
	return dueRow(row.ID, row.PublicID, row.UserID, row.LotID, row.Status, row.PolicyVersionID,
		row.WindowStart, row.WindowEnd, row.ArrivalAt, row.FeeCents), true, nil
}

// ListDueNoShows implements reservations.Repo.
func (r *Repo) ListDueNoShows(ctx context.Context, now time.Time, afterID int64, limit int) ([]int64, error) {
	ids, err := r.q(ctx).ListDueNoShows(ctx, dbgen.ListDueNoShowsParams{Now: ts(now), AfterID: afterID, RowLimit: int32(limit)})
	if err != nil {
		return nil, fmt.Errorf("reservations: list due no-shows: %w", err)
	}
	return ids, nil
}

// LockDueNoShow implements reservations.Repo.
func (r *Repo) LockDueNoShow(ctx context.Context, id int64, now time.Time) (reservations.ApplyRow, bool, error) {
	row, err := r.q(ctx).LockDueNoShow(ctx, dbgen.LockDueNoShowParams{ID: id, Now: ts(now)})
	if errors.Is(err, pgx.ErrNoRows) {
		return reservations.ApplyRow{}, false, nil
	}
	if err != nil {
		return reservations.ApplyRow{}, false, fmt.Errorf("reservations: lock due no-show %d: %w", id, err)
	}
	out := dueRow(row.ID, row.PublicID, row.UserID, row.LotID, row.Status, row.PolicyVersionID,
		row.WindowStart, row.WindowEnd, row.ArrivalAt, row.FeeCents)
	out.ReopenedAt = optTime(row.ReopenedAt)
	return out, true, nil
}

// ExpireNoShow implements reservations.Repo.
func (r *Repo) ExpireNoShow(ctx context.Context, id int64, now time.Time) error {
	n, err := r.q(ctx).ExpireReservationNoShow(ctx, dbgen.ExpireReservationNoShowParams{ID: id, Now: ts(now)})
	if err != nil {
		return fmt.Errorf("reservations: expire no-show %d: %w", id, err)
	}
	if n != 1 {
		return fmt.Errorf("reservations: expire no-show %d: not confirmed", id)
	}
	return nil
}

// CountNoShows implements reservations.Repo.
func (r *Repo) CountNoShows(ctx context.Context, userID int64, now time.Time, windowDays int) (int, error) {
	n, err := r.q(ctx).CountNoShows(ctx, dbgen.CountNoShowsParams{UserID: userID, Now: ts(now), WindowDays: int32(windowDays)})
	if err != nil {
		return 0, fmt.Errorf("reservations: count no-shows: %w", err)
	}
	return int(n), nil
}

// BlockUser implements reservations.Repo.
func (r *Repo) BlockUser(ctx context.Context, userID int64, now time.Time, blockDays int) (time.Time, error) {
	t, err := r.q(ctx).BlockUserReservations(ctx, dbgen.BlockUserReservationsParams{UserID: userID, Now: ts(now), BlockDays: int32(blockDays)})
	if err != nil {
		return time.Time{}, fmt.Errorf("reservations: block user %d: %w", userID, err)
	}
	return t.Time.UTC(), nil
}

// PolicyByID implements reservations.Repo.
func (r *Repo) PolicyByID(ctx context.Context, id int64) (reservations.Policy, error) {
	p, err := r.q(ctx).GetPolicyVersionByID(ctx, id)
	if err != nil {
		return reservations.Policy{}, fmt.Errorf("reservations: read policy %d: %w", id, err)
	}
	return reservations.Policy{
		VersionID: p.ID, NoShowThreshold: int(p.NoshowBlockThreshold),
		NoShowWindowDays: int(p.NoshowWindowDays), NoShowBlockDays: int(p.NoshowBlockDays),
	}, nil
}

// ListDueReminders implements reservations.Repo.
func (r *Repo) ListDueReminders(ctx context.Context, now time.Time, afterID int64, limit int) ([]reservations.ReminderRow, error) {
	rows, err := r.q(ctx).ListDueReminders(ctx, dbgen.ListDueRemindersParams{Now: ts(now), AfterID: afterID, RowLimit: int32(limit)})
	if err != nil {
		return nil, fmt.Errorf("reservations: list due reminders: %w", err)
	}
	out := make([]reservations.ReminderRow, len(rows))
	for i, row := range rows {
		out[i] = reservations.ReminderRow{
			ID: row.ID, UserID: row.UserID, PublicID: row.PublicID, ArrivalAt: row.ArrivalAt.Time.UTC(),
			Window:    reservations.Window{Start: row.WindowStart.Time.UTC(), End: row.WindowEnd.Time.UTC()},
			SpaceCode: row.SpaceCode.String, LevelCode: row.LevelCode.String,
			LevelName: row.LevelName.String, BlockName: row.BlockName.String,
		}
	}
	return out, nil
}

func optTime(t pgtype.Timestamptz) *time.Time {
	if !t.Valid {
		return nil
	}
	u := t.Time.UTC()
	return &u
}

func optString(t pgtype.Text) *string {
	if !t.Valid {
		return nil
	}
	return &t.String
}

// adminRow maps the columns the list and the detail queries share. A deleted
// account has no driver.
func adminRow(id uuid.UUID, status string, arrival, wStart, wEnd pgtype.Timestamptz, fee int64, created pgtype.Timestamptz,
	plate string, cancelledBy, refundReason pgtype.Text, checkedIn pgtype.Timestamptz,
	driverID uuid.UUID, email, first, last string, deleted bool, stay pgtype.UUID) reservations.AdminReservation {
	out := reservations.AdminReservation{
		ID: id, Status: reservations.Status(status), ArrivalAt: arrival.Time.UTC(),
		WindowStart: wStart.Time.UTC(), WindowEnd: wEnd.Time.UTC(), FeeCents: fee, CreatedAt: created.Time.UTC(),
		PlateDisplay: plate, CancelledBy: optString(cancelledBy), RefundReason: optString(refundReason),
		CheckedInAt: optTime(checkedIn),
	}
	if !deleted {
		out.Driver = &reservations.AdminDriver{ID: driverID, Email: email, FirstName: first, LastName: last}
	}
	if stay.Valid {
		sid := uuid.UUID(stay.Bytes)
		out.StayID = &sid
	}
	return out
}

// AdminList implements reservations.Repo.
func (r *Repo) AdminList(ctx context.Context, lotID int64, q reservations.AdminQuery) ([]reservations.AdminReservation, error) {
	p := dbgen.ListAdminReservationsParams{LotID: lotID, PageSize: int32(q.Limit)}
	if q.Status != "" {
		p.Status = pgtype.Text{String: string(q.Status), Valid: true}
	}
	if q.From != nil {
		p.FromAt = ts(*q.From)
	}
	if q.To != nil {
		p.ToAt = ts(*q.To)
	}
	if q.Plate != "" {
		p.Plate = pgtype.Text{String: q.Plate, Valid: true}
	}
	if q.EmailPrefix != "" {
		p.EmailPrefix = pgtype.Text{String: q.EmailPrefix, Valid: true}
	}
	if q.IDPrefix != "" {
		p.IDPrefix = pgtype.Text{String: q.IDPrefix, Valid: true}
	}
	if q.After != nil {
		p.AfterAt = ts(q.After.CreatedAt)
		p.AfterID = pgtype.UUID{Bytes: q.After.PublicID, Valid: true}
	}
	rows, err := r.q(ctx).ListAdminReservations(ctx, p)
	if err != nil {
		return nil, fmt.Errorf("reservations: admin list: %w", err)
	}
	out := make([]reservations.AdminReservation, len(rows))
	for i, x := range rows {
		out[i] = adminRow(x.PublicID, x.Status, x.ArrivalAt, x.WindowStart, x.WindowEnd, x.FeeCents, x.CreatedAt,
			x.PlateDisplay, x.CancelledBy, x.RefundReason, x.CheckedInAt,
			x.DriverID, x.DriverEmail, x.DriverFirstName, x.DriverLastName, x.DriverDeleted, x.StayID)
	}
	return out, nil
}

// AdminListForUser implements reservations.Repo.
func (r *Repo) AdminListForUser(ctx context.Context, lotID, userID int64, limit int) ([]reservations.AdminReservation, error) {
	rows, err := r.q(ctx).ListReservationsOfUser(ctx, dbgen.ListReservationsOfUserParams{
		LotID: lotID, UserID: userID, PageSize: int32(limit),
	})
	if err != nil {
		return nil, fmt.Errorf("reservations: admin list for user: %w", err)
	}
	out := make([]reservations.AdminReservation, len(rows))
	for i, x := range rows {
		out[i] = adminRow(x.PublicID, x.Status, x.ArrivalAt, x.WindowStart, x.WindowEnd, x.FeeCents, x.CreatedAt,
			x.PlateDisplay, x.CancelledBy, x.RefundReason, x.CheckedInAt,
			x.DriverID, x.DriverEmail, x.DriverFirstName, x.DriverLastName, x.DriverDeleted, x.StayID)
	}
	return out, nil
}

// AdminDetail implements reservations.Repo.
func (r *Repo) AdminDetail(ctx context.Context, lotID int64, id uuid.UUID) (reservations.AdminReservationDetailRow, error) {
	q := r.q(ctx)
	x, err := q.GetAdminReservation(ctx, dbgen.GetAdminReservationParams{LotID: lotID, PublicID: id})
	if errors.Is(err, pgx.ErrNoRows) {
		return reservations.AdminReservationDetailRow{}, reservations.ErrNotFound
	}
	if err != nil {
		return reservations.AdminReservationDetailRow{}, fmt.Errorf("reservations: admin detail: %w", err)
	}
	out := reservations.AdminReservationDetailRow{
		AdminReservation: adminRow(x.PublicID, x.Status, x.ArrivalAt, x.WindowStart, x.WindowEnd, x.FeeCents, x.CreatedAt,
			x.PlateDisplay, x.CancelledBy, x.RefundReason, x.CheckedInAt,
			x.DriverID, x.DriverEmail, x.DriverFirstName, x.DriverLastName, x.DriverDeleted, x.StayID),
		ConfirmedAt: optTime(x.ConfirmedAt), CancelledAt: optTime(x.CancelledAt),
		CompletedAt: optTime(x.CompletedAt), ExpiredAt: optTime(x.ExpiredAt),
		StayEnteredAt: optTime(x.StayEnteredAt), StayExitedAt: optTime(x.StayExitedAt),
		Payments: []reservations.AdminPayment{}, Refunds: []reservations.AdminRefund{},
		Accessible: x.AccessibleRequested, SpaceHistory: []reservations.SpaceHistoryEntry{},
	}
	rid := pgtype.Int8{Int64: x.ID, Valid: true}
	pays, err := q.ListAdminReservationPayments(ctx, rid)
	if err != nil {
		return out, fmt.Errorf("reservations: admin payments: %w", err)
	}
	for _, p := range pays {
		ap := reservations.AdminPayment{
			ID: p.PublicID, Kind: p.Kind, Method: p.Method, AmountCents: p.AmountCents, Status: p.Status,
			CardBrand: optString(p.CardBrand), CardLast4: optString(p.CardLast4), FailureCode: optString(p.FailureCode),
			CreatedAt: p.CreatedAt.Time.UTC(), SucceededAt: optTime(p.SucceededAt), FailedAt: optTime(p.FailedAt),
		}
		if p.Status == "succeeded" || p.Status == "refunded" {
			no := gate.ReceiptNo(p.ID)
			ap.ReceiptNo = &no
		}
		out.Payments = append(out.Payments, ap)
	}
	if x.SpaceCode.Valid {
		out.Space = &reservations.SpaceRef{
			Code: x.SpaceCode.String, Kind: x.SpaceKind.String,
			Level: reservations.NameRef{Code: x.LevelCode.String, Name: x.LevelName.String},
			Block: reservations.NameRef{Code: x.BlockCode.String, Name: x.BlockName.String},
		}
	}
	hist, err := q.ListReservationSpaceHistory(ctx, id.String())
	if err != nil {
		return out, fmt.Errorf("reservations: admin space history: %w", err)
	}
	// The query returns the newest 50 first; the answer is oldest first.
	for i := len(hist) - 1; i >= 0; i-- {
		h := hist[i]
		if h.Reason == "" {
			// An audit row without a reason is not a contract entry: the strict
			// client enum would reject the whole detail.
			continue
		}
		out.SpaceHistory = append(out.SpaceHistory, reservations.SpaceHistoryEntry{
			At: h.OccurredAt.Time.UTC(), From: emptyNil(h.FromSpace), To: emptyNil(h.ToSpace), Reason: h.Reason,
		})
	}
	ex, err := q.GetArrivalExceptionOfReservation(ctx, x.ID)
	switch {
	case errors.Is(err, pgx.ErrNoRows):
	case err != nil:
		return out, fmt.Errorf("reservations: admin arrival exception: %w", err)
	default:
		v := arrivalView(dbgen.ListArrivalExceptionsRow(ex))
		out.ArrivalException = &v
	}
	refs, err := q.ListAdminReservationRefunds(ctx, rid)
	if err != nil {
		return out, fmt.Errorf("reservations: admin refunds: %w", err)
	}
	for _, f := range refs {
		out.Refunds = append(out.Refunds, reservations.AdminRefund{
			ID: f.PublicID, Status: f.Status, AmountCents: f.AmountCents, Reason: f.Reason,
			CreatedAt: f.CreatedAt.Time.UTC(), SucceededAt: optTime(f.SucceededAt), FailedAt: optTime(f.FailedAt),
		})
	}
	return out, nil
}

// LockSpaceAssignment implements reservations.Repo. The query is one
// pg_advisory_xact_lock; SetTxLimits' lock_timeout bounds the wait (preflight F31).
func (r *Repo) LockSpaceAssignment(ctx context.Context, lotID int64) error {
	if err := r.q(ctx).LockSpaceAssignment(ctx, reservations.SpaceAssignKey(lotID)); err != nil {
		return fmt.Errorf("reservations: lock space assignment of lot %d: %w", lotID, err)
	}
	return nil
}

// PickSpace implements reservations.Repo.
func (r *Repo) PickSpace(ctx context.Context, in reservations.PickInput) (reservations.Assignment, bool, error) {
	kind := "standard"
	if in.Accessible {
		kind = "accessible"
	}
	row, err := r.q(ctx).PickSpace(ctx, dbgen.PickSpaceParams{
		LotID: in.LotID, Kind: kind, ExcludeID: in.ExcludeSpaceID, FreeNow: in.FreeNow,
		ReservationID: in.ReservationID, WindowStart: ts(in.Window.Start), WindowEnd: ts(in.Window.End),
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return reservations.Assignment{}, false, nil
	}
	if err != nil {
		return reservations.Assignment{}, false, fmt.Errorf("reservations: pick space for reservation %d: %w", in.ReservationID, err)
	}
	return reservations.Assignment{
		SpaceID: row.ID, Code: row.Code, LevelCode: row.LevelCode, LevelName: row.LevelName,
		BlockCode: row.BlockCode, BlockName: row.BlockName,
	}, true, nil
}

// OpenSpaceUnassignedAlert implements reservations.Repo.
func (r *Repo) OpenSpaceUnassignedAlert(ctx context.Context, lotID int64, reservationPublicID uuid.UUID, reason string, now time.Time) error {
	err := r.q(ctx).OpenSpaceUnassignedAlert(ctx, dbgen.OpenSpaceUnassignedAlertParams{
		LotID: lotID, ReservationPublicID: reservationPublicID.String(), Reason: reason, Now: ts(now),
	})
	if err != nil {
		return fmt.Errorf("reservations: open space_unassigned alert: %w", err)
	}
	return nil
}

// optInt8 is the value of a nullable bigint, nil for null.
func optInt8(v pgtype.Int8) *int64 {
	if !v.Valid {
		return nil
	}
	return &v.Int64
}

// ListGuardCandidates implements reservations.Repo.
func (r *Repo) ListGuardCandidates(ctx context.Context, now time.Time, afterID int64, limit int) ([]int64, error) {
	debounce, gap := reservations.GuardCutoffs(now)
	ids, err := r.q(ctx).ListGuardCandidates(ctx, dbgen.ListGuardCandidatesParams{
		Now: ts(now), AfterID: afterID, DebounceCutoff: ts(debounce), GapCutoff: ts(gap), RowLimit: int32(limit),
	})
	if err != nil {
		return nil, fmt.Errorf("reservations: list guard candidates: %w", err)
	}
	return ids, nil
}

// ListGuardCandidatesForSpace implements reservations.Repo.
func (r *Repo) ListGuardCandidatesForSpace(ctx context.Context, lotID int64, code string, now time.Time) ([]int64, error) {
	debounce, gap := reservations.GuardCutoffs(now)
	ids, err := r.q(ctx).ListGuardCandidatesForSpace(ctx, dbgen.ListGuardCandidatesForSpaceParams{
		LotID: lotID, Now: ts(now), Code: code, DebounceCutoff: ts(debounce), GapCutoff: ts(gap),
	})
	if err != nil {
		return nil, fmt.Errorf("reservations: list guard candidates of space %s: %w", code, err)
	}
	return ids, nil
}

// LockGuardCandidate implements reservations.Repo.
func (r *Repo) LockGuardCandidate(ctx context.Context, id int64, now time.Time) (reservations.GuardRow, bool, error) {
	debounce, gap := reservations.GuardCutoffs(now)
	row, err := r.q(ctx).LockGuardCandidate(ctx, dbgen.LockGuardCandidateParams{
		ID: id, Now: ts(now), DebounceCutoff: ts(debounce), GapCutoff: ts(gap),
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return reservations.GuardRow{}, false, nil
	}
	if err != nil {
		return reservations.GuardRow{}, false, fmt.Errorf("reservations: lock guard candidate %d: %w", id, err)
	}
	out := withSpaceState(applyRow(row.ID, row.PublicID, row.UserID, row.LotID, row.Status, row.WindowStart, row.WindowEnd),
		row.AccessibleRequested, row.SpaceID, row.SpaceAssignedAt, row.SpaceWaitingSince)
	out.ArrivalAt = row.ArrivalAt.Time.UTC()
	return reservations.GuardRow{ApplyRow: out, Reason: row.Reason, SpaceCode: row.SpaceCode}, true, nil
}

// SetSpace implements reservations.Repo.
func (r *Repo) SetSpace(ctx context.Context, id int64, space *int64, waitingSince, assignedAt *time.Time, now time.Time) error {
	arg := dbgen.SetReservationSpaceParams{ID: id, Now: ts(now)}
	if space != nil {
		arg.SpaceID = pgtype.Int8{Int64: *space, Valid: true}
	}
	if waitingSince != nil {
		arg.WaitingSince = ts(*waitingSince)
	}
	if assignedAt != nil {
		arg.AssignedAt = ts(*assignedAt)
	}
	n, err := r.q(ctx).SetReservationSpace(ctx, arg)
	if pgErr, ok := errors.AsType[*pgconn.PgError](err); ok && pgErr.Code == "23P01" {
		return reservations.ErrSpaceTaken
	}
	if err != nil {
		return fmt.Errorf("reservations: set space of %d: %w", id, err)
	}
	if n != 1 {
		return fmt.Errorf("reservations: set space of %d: not confirmed", id)
	}
	return nil
}

// ResolveSpaceUnassignedAlert implements reservations.Repo.
func (r *Repo) ResolveSpaceUnassignedAlert(ctx context.Context, reservationPublicID uuid.UUID, note string, now time.Time) (bool, error) {
	n, err := r.q(ctx).ResolveSpaceUnassignedAlert(ctx, dbgen.ResolveSpaceUnassignedAlertParams{
		ReservationPublicID: reservationPublicID.String(), Note: pgtype.Text{String: note, Valid: true}, Now: ts(now),
	})
	if err != nil {
		return false, fmt.Errorf("reservations: resolve space_unassigned alert: %w", err)
	}
	return n > 0, nil
}

// ResolveStaleSpaceAlerts implements reservations.Repo.
func (r *Repo) ResolveStaleSpaceAlerts(ctx context.Context, now time.Time) (int, error) {
	n, err := r.q(ctx).ResolveStaleSpaceAlerts(ctx, ts(now))
	if err != nil {
		return 0, fmt.Errorf("reservations: resolve stale space_unassigned alerts: %w", err)
	}
	return int(n), nil
}

// emptyNil maps the empty string to nil: the history query reads a JSON null space as empty.
func emptyNil(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}

// LockLotForBookingByID implements reservations.Repo.
func (r *Repo) LockLotForBookingByID(ctx context.Context, lotID int64) (reservations.Lot, error) {
	row, err := r.q(ctx).LockLotForBookingByID(ctx, lotID)
	if errors.Is(err, pgx.ErrNoRows) {
		return reservations.Lot{}, reservations.ErrNotFound
	}
	if err != nil {
		return reservations.Lot{}, fmt.Errorf("reservations: lock lot %d: %w", lotID, err)
	}
	return reservations.Lot{
		ID: row.ID, PublicID: row.PublicID, Closed: row.Status == "closed",
		Capacity: int(row.Capacity), OutOfService: int(row.OutOfService),
	}, nil
}

// LockForReopen implements reservations.Repo.
func (r *Repo) LockForReopen(ctx context.Context, lotID int64, id uuid.UUID) (reservations.ReopenRow, error) {
	row, err := r.q(ctx).LockReservationForReopen(ctx, dbgen.LockReservationForReopenParams{LotID: lotID, PublicID: id})
	if errors.Is(err, pgx.ErrNoRows) {
		return reservations.ReopenRow{}, reservations.ErrNotFound
	}
	if err != nil {
		return reservations.ReopenRow{}, fmt.Errorf("reservations: lock reservation %s for reopen: %w", id, err)
	}
	out := dueRow(row.ID, row.PublicID, row.UserID, row.LotID, row.Status, row.PolicyVersionID,
		row.WindowStart, row.WindowEnd, row.ArrivalAt, row.FeeCents)
	out.PlateDisplay, out.Accessible = row.PlateDisplay, row.AccessibleRequested
	return reservations.ReopenRow{ApplyRow: out, ExpiredAt: optTime(row.ExpiredAt), SpaceCode: row.SpaceCode}, nil
}

// UserForReopen implements reservations.Repo.
func (r *Repo) UserForReopen(ctx context.Context, userID int64) (reservations.ReopenUser, error) {
	row, err := r.q(ctx).GetUserForReopen(ctx, userID)
	if errors.Is(err, pgx.ErrNoRows) {
		return reservations.ReopenUser{}, reservations.ErrNotFound
	}
	if err != nil {
		return reservations.ReopenUser{}, fmt.Errorf("reservations: lock user %d for reopen: %w", userID, err)
	}
	return reservations.ReopenUser{Status: row.Status, Deleted: row.DeletedAt.Valid, BlockedUntil: optTime(row.ReservationBlockedUntil)}, nil
}

// HasOtherActive implements reservations.Repo.
func (r *Repo) HasOtherActive(ctx context.Context, userID, reservationID int64) (bool, error) {
	ok, err := r.q(ctx).HasOtherActiveReservation(ctx, dbgen.HasOtherActiveReservationParams{UserID: userID, ReservationID: reservationID})
	if err != nil {
		return false, fmt.Errorf("reservations: check other active of user %d: %w", userID, err)
	}
	return ok, nil
}

// Reopen implements reservations.Repo.
func (r *Repo) Reopen(ctx context.Context, id int64, w reservations.Window, now time.Time) error {
	n, err := r.q(ctx).ReopenReservation(ctx, dbgen.ReopenReservationParams{
		ID: id, Now: ts(now), WindowStart: ts(w.Start), WindowEnd: ts(w.End),
	})
	if pgErr, ok := errors.AsType[*pgconn.PgError](err); ok && pgErr.Code == "23505" && pgErr.ConstraintName == activeKey {
		return reservations.ErrActiveExists
	}
	if err != nil {
		return fmt.Errorf("reservations: reopen %d: %w", id, err)
	}
	if n != 1 {
		return fmt.Errorf("reservations: reopen %d: neither confirmed nor expired_no_show", id)
	}
	return nil
}

// ArrivalExceptionExists implements reservations.Repo.
func (r *Repo) ArrivalExceptionExists(ctx context.Context, reservationID int64) (bool, error) {
	ok, err := r.q(ctx).ArrivalExceptionExists(ctx, reservationID)
	if err != nil {
		return false, fmt.Errorf("reservations: read arrival exception of %d: %w", reservationID, err)
	}
	return ok, nil
}

// InsertArrivalException implements reservations.Repo.
func (r *Repo) InsertArrivalException(ctx context.Context, e reservations.NewArrivalException) (uuid.UUID, error) {
	arg := dbgen.InsertArrivalExceptionParams{
		LotID: e.LotID, ReservationID: e.ReservationID, Reason: e.Reason, ReopenMinutes: int32(e.ReopenMinutes),
		PreviousStatus: string(e.PreviousStatus), PreviousStart: ts(e.PreviousWindow.Start), PreviousEnd: ts(e.PreviousWindow.End),
		ReopenedStart: ts(e.ReopenedWindow.Start), ReopenedEnd: ts(e.ReopenedWindow.End), CreatedBy: e.CreatedBy, Now: ts(e.Now),
	}
	if e.PreviousExpiredAt != nil {
		arg.PreviousExpiredAt = ts(*e.PreviousExpiredAt)
	}
	if e.PreviousBlockedUntil != nil {
		arg.PreviousBlockedUntil = ts(*e.PreviousBlockedUntil)
	}
	id, err := r.q(ctx).InsertArrivalException(ctx, arg)
	if err != nil {
		return uuid.Nil, fmt.Errorf("reservations: insert arrival exception of %d: %w", e.ReservationID, err)
	}
	return id, nil
}

// LiftBlockIfSetAt implements reservations.Repo.
func (r *Repo) LiftBlockIfSetAt(ctx context.Context, userID int64, expiredAt time.Time, blockDays int) (bool, error) {
	n, err := r.q(ctx).LiftNoShowBlock(ctx, dbgen.LiftNoShowBlockParams{UserID: userID, ExpiredAt: ts(expiredAt), BlockDays: int32(blockDays)})
	if err != nil {
		return false, fmt.Errorf("reservations: lift block of user %d: %w", userID, err)
	}
	return n == 1, nil
}

// arrivalView maps the row of the exceptions queries.
func arrivalView(x dbgen.ListArrivalExceptionsRow) reservations.ArrivalExceptionView {
	return reservations.ArrivalExceptionView{
		ID: x.PublicID, CreatedAt: x.CreatedAt.Time.UTC(), ReservationID: x.ReservationPublicID,
		ArrivalAt: x.ArrivalAt.Time.UTC(), PlateDisplay: x.PlateDisplay, DriverName: x.DriverName,
		Reason: x.Reason, ReopenMinutes: int(x.ReopenMinutes),
		ReopenedWindow:    reservations.ReopenedWindow{Start: x.ReopenedStart.Time.UTC(), End: x.ReopenedEnd.Time.UTC()},
		PreviousStatus:    reservations.Status(x.PreviousStatus),
		CreatedBy:         reservations.NamedRef{ID: x.CreatedByID, Name: x.CreatedByName},
		ReservationStatus: reservations.Status(x.ReservationStatus), RowID: x.RowID,
	}
}

// ListArrivalExceptions implements reservations.Repo.
func (r *Repo) ListArrivalExceptions(ctx context.Context, lotID int64, q reservations.ArrivalExceptionQuery) ([]reservations.ArrivalExceptionView, error) {
	p := dbgen.ListArrivalExceptionsParams{LotID: lotID, PageSize: int32(q.Limit)}
	if q.From != nil {
		p.FromAt = ts(*q.From)
	}
	if q.To != nil {
		p.ToAt = ts(*q.To)
	}
	if q.After != nil {
		p.AfterAt = ts(q.After.CreatedAt)
		p.AfterID = pgtype.Int8{Int64: q.After.RowID, Valid: true}
	}
	rows, err := r.q(ctx).ListArrivalExceptions(ctx, p)
	if err != nil {
		return nil, fmt.Errorf("reservations: list arrival exceptions: %w", err)
	}
	out := make([]reservations.ArrivalExceptionView, len(rows))
	for i, x := range rows {
		out[i] = arrivalView(x)
	}
	return out, nil
}
