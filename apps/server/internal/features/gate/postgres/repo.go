// Package postgres implements gate.Repo over sqlc.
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
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database/dbgen"
)

// Repo is the Postgres gate.Repo. Every method runs on the transaction in
// the context and fails without one: a gate write outside the event
// transaction would escape its rollback.
type Repo struct{}

var _ gate.Repo = Repo{}

// NewRepo returns a Repo.
func NewRepo() Repo { return Repo{} }

func q(ctx context.Context) (*dbgen.Queries, error) {
	tx, err := database.MustTx(ctx)
	if err != nil {
		return nil, fmt.Errorf("gate: %w", err)
	}
	return dbgen.New(tx), nil
}

// UpdateSpaceFromSensor implements gate.Repo. It reports whether the public
// status changed; a sensor-only write on an out-of-service space is false.
func (Repo) UpdateSpaceFromSensor(ctx context.Context, lotID int64, code, state string, now time.Time) (bool, error) {
	qs, err := q(ctx)
	if err != nil {
		return false, err
	}
	changed, err := qs.UpdateSpaceFromSensor(ctx, dbgen.UpdateSpaceFromSensorParams{
		State: state, Now: pgtype.Timestamptz{Time: now, Valid: true}, LotID: lotID, Code: code,
	})
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		return false, nil
	case err != nil:
		return false, fmt.Errorf("gate: update space from sensor: %w", err)
	}
	return changed, nil
}

// SpaceExists implements gate.Repo.
func (Repo) SpaceExists(ctx context.Context, lotID int64, code string) (bool, error) {
	qs, err := q(ctx)
	if err != nil {
		return false, err
	}
	ok, err := qs.SpaceExists(ctx, dbgen.SpaceExistsParams{LotID: lotID, Code: code})
	if err != nil {
		return false, fmt.Errorf("gate: space exists: %w", err)
	}
	return ok, nil
}

// NotifySpaceChanged implements gate.Repo.
func (Repo) NotifySpaceChanged(ctx context.Context, lotID int64, code, state string) error {
	qs, err := q(ctx)
	if err != nil {
		return err
	}
	if err := qs.NotifySpaceChanged(ctx, strconv.FormatInt(lotID, 10)+":"+code+":"+state); err != nil {
		return fmt.Errorf("gate: notify space changed: %w", err)
	}
	return nil
}

// LockLotOccupancy implements gate.Repo.
func (Repo) LockLotOccupancy(ctx context.Context, lotID int64) (gate.LotOccupancy, error) {
	qs, err := q(ctx)
	if err != nil {
		return gate.LotOccupancy{}, err
	}
	row, err := qs.LockLotOccupancy(ctx, lotID)
	if err != nil {
		return gate.LotOccupancy{}, fmt.Errorf("gate: lock lot occupancy: %w", err)
	}
	return gate.LotOccupancy{Occupied: int(row.Occupied), Capacity: int(row.Capacity), Closed: row.Status == "closed"}, nil
}

// CountOutOfService implements gate.Repo.
func (Repo) CountOutOfService(ctx context.Context, lotID int64) (int, error) {
	qs, err := q(ctx)
	if err != nil {
		return 0, err
	}
	n, err := qs.CountOutOfService(ctx, lotID)
	if err != nil {
		return 0, fmt.Errorf("gate: count out of service: %w", err)
	}
	return int(n), nil
}

// CountFreshPending implements gate.Repo.
func (Repo) CountFreshPending(ctx context.Context, lotID int64, now time.Time) (int, error) {
	qs, err := q(ctx)
	if err != nil {
		return 0, err
	}
	n, err := qs.CountFreshPending(ctx, dbgen.CountFreshPendingParams{LotID: lotID, Now: ts(now)})
	if err != nil {
		return 0, fmt.Errorf("gate: count fresh pending: %w", err)
	}
	return int(n), nil
}

// ActiveCardByHash implements gate.Repo.
func (Repo) ActiveCardByHash(ctx context.Context, lotID int64, hash []byte) (gate.Card, error) {
	qs, err := q(ctx)
	if err != nil {
		return gate.Card{}, err
	}
	row, err := qs.GetActiveCardByHash(ctx, dbgen.GetActiveCardByHashParams{LotID: lotID, Hash: hash})
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		return gate.Card{}, gate.ErrNotFound
	case err != nil:
		return gate.Card{}, fmt.Errorf("gate: active card: %w", err)
	}
	return gate.Card{ID: row.ID, PublicID: row.PublicID}, nil
}

// CardHasOpenStay implements gate.Repo. Called under the lot lock, it locks
// the open stay it finds (M2C-29: lot, then stays).
func (Repo) CardHasOpenStay(ctx context.Context, lotID, cardID int64) (bool, error) {
	qs, err := q(ctx)
	if err != nil {
		return false, err
	}
	_, err = qs.GetOpenStayByCardForUpdate(ctx, dbgen.GetOpenStayByCardForUpdateParams{
		LotID: lotID, EmployeeCardID: pgtype.Int8{Int64: cardID, Valid: true},
	})
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		return false, nil
	case err != nil:
		return false, fmt.Errorf("gate: open stay of card: %w", err)
	}
	return true, nil
}

// InsertStay implements gate.Repo. The error never carries the driver's
// text, which could quote the ticket code hash.
func (Repo) InsertStay(ctx context.Context, s gate.NewStay) (uuid.UUID, error) {
	qs, err := q(ctx)
	if err != nil {
		return uuid.Nil, err
	}
	p := dbgen.InsertStayParams{
		LotID: s.LotID, CredentialKind: gate.KindTicket, TicketCodeHash: s.TicketCodeHash,
		Status: string(gate.StatusEntryPending), TariffVersionID: s.TariffVersionID, Now: ts(s.AcceptedAt),
	}
	if s.Status != "" {
		p.Status = string(s.Status)
	}
	if !s.EnteredAt.IsZero() {
		p.EnteredAt = ts(s.EnteredAt)
	}
	if s.IssuedChannel != "" {
		p.IssuedChannel = pgtype.Text{String: s.IssuedChannel, Valid: true}
	}
	if s.IssuedBy != 0 {
		p.IssuedBy = pgtype.Int8{Int64: s.IssuedBy, Valid: true}
	}
	if s.PlateDisplay != "" {
		p.PlateDisplay = pgtype.Text{String: s.PlateDisplay, Valid: true}
	}
	switch {
	case s.EmployeeCardID != 0:
		p.CredentialKind, p.TicketCodeHash = gate.KindEmployeeCard, nil
		p.EmployeeCardID = pgtype.Int8{Int64: s.EmployeeCardID, Valid: true}
	case s.ReservationID != 0:
		p.CredentialKind, p.TicketCodeHash = gate.KindReservation, nil
		p.ReservationID = pgtype.Int8{Int64: s.ReservationID, Valid: true}
	}
	row, err := qs.InsertStay(ctx, p)
	if err != nil {
		if pgErr, ok := errors.AsType[*pgconn.PgError](err); ok {
			return uuid.Nil, fmt.Errorf("gate: insert stay: SQLSTATE %s (%s)", pgErr.Code, pgErr.ConstraintName)
		}
		return uuid.Nil, fmt.Errorf("gate: insert stay: %w", err)
	}
	return row.PublicID, nil
}

func ts(t time.Time) pgtype.Timestamptz { return pgtype.Timestamptz{Time: t, Valid: true} }

// StayForUpdate implements gate.Repo.
func (Repo) StayForUpdate(ctx context.Context, lotID int64, publicID uuid.UUID) (gate.Stay, error) {
	qs, err := q(ctx)
	if err != nil {
		return gate.Stay{}, err
	}
	return toStay(qs.GetStayForUpdate(ctx, dbgen.GetStayForUpdateParams{LotID: lotID, PublicID: publicID}))
}

// toStay maps a locked stays row, or its lookup error.
func toStay(row dbgen.Stay, err error) (gate.Stay, error) {
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		return gate.Stay{}, gate.ErrNotFound
	case err != nil:
		return gate.Stay{}, fmt.Errorf("gate: stay for update: %w", err)
	}
	return gate.Stay{
		ID: row.ID, PublicID: row.PublicID, LotID: row.LotID, CredentialKind: row.CredentialKind,
		Status: gate.Status(row.Status), EmployeeCardID: row.EmployeeCardID.Int64, TariffVersionID: row.TariffVersionID,
		AcceptedAt: row.AcceptedAt.Time, EnteredAt: row.EnteredAt.Time, PaidAt: row.PaidAt.Time, ExitDeadlineAt: row.ExitDeadlineAt.Time, ExitAuthorizedAt: row.ExitAuthorizedAt.Time,
		LostTicket: row.LostTicket, ReservationID: row.ReservationID.Int64,
	}, nil
}

// ActivateStay implements gate.Repo. Exactly one row must change: the
// caller holds the stay's lock and has checked its status.
func (Repo) ActivateStay(ctx context.Context, lotID, stayID int64, now time.Time) error {
	qs, err := q(ctx)
	if err != nil {
		return err
	}
	n, err := qs.ActivateStay(ctx, dbgen.ActivateStayParams{Now: ts(now), LotID: lotID, ID: stayID})
	if err != nil {
		return fmt.Errorf("gate: activate stay: %w", err)
	}
	if n != 1 {
		return fmt.Errorf("gate: activate stay %d: %d rows changed", stayID, n)
	}
	return nil
}

// BumpOccupancy implements gate.Repo.
func (Repo) BumpOccupancy(ctx context.Context, lotID int64, delta int, now time.Time) (int64, error) {
	qs, err := q(ctx)
	if err != nil {
		return 0, err
	}
	version, err := qs.BumpOccupancy(ctx, dbgen.BumpOccupancyParams{Delta: int32(delta), Now: ts(now), LotID: lotID})
	if err != nil {
		return 0, fmt.Errorf("gate: bump occupancy: %w", err)
	}
	return version, nil
}

// NotifyLotChanged implements gate.Repo.
func (Repo) NotifyLotChanged(ctx context.Context, lotID, version int64) error {
	qs, err := q(ctx)
	if err != nil {
		return err
	}
	if err := qs.NotifyLotChanged(ctx, dbgen.NotifyLotChangedParams{LotID: lotID, Version: version}); err != nil {
		return fmt.Errorf("gate: notify lot changed: %w", err)
	}
	return nil
}

// StayByTicketHashForUpdate implements gate.Repo.
func (Repo) StayByTicketHashForUpdate(ctx context.Context, lotID int64, hash []byte) (gate.Stay, error) {
	qs, err := q(ctx)
	if err != nil {
		return gate.Stay{}, err
	}
	return toStay(qs.GetStayByTicketHashForUpdate(ctx, dbgen.GetStayByTicketHashForUpdateParams{LotID: lotID, TicketCodeHash: hash}))
}

// OpenCardStayForUpdate implements gate.Repo.
func (Repo) OpenCardStayForUpdate(ctx context.Context, lotID, cardID int64) (gate.Stay, error) {
	qs, err := q(ctx)
	if err != nil {
		return gate.Stay{}, err
	}
	return toStay(qs.GetOpenStayByCardForUpdate(ctx, dbgen.GetOpenStayByCardForUpdateParams{
		LotID: lotID, EmployeeCardID: pgtype.Int8{Int64: cardID, Valid: true},
	}))
}

// PaymentTotals implements gate.Repo.
func (Repo) PaymentTotals(ctx context.Context, lotID, stayID int64) (int64, error) {
	qs, err := q(ctx)
	if err != nil {
		return 0, err
	}
	row, err := qs.PaymentTotals(ctx, dbgen.PaymentTotalsParams{LotID: lotID, StayID: pgtype.Int8{Int64: stayID, Valid: true}})
	if err != nil {
		return 0, fmt.Errorf("gate: payment totals: %w", err)
	}
	return row.PaidCents, nil
}

// InsertPayment implements gate.Repo: a succeeded parking fee.
func (Repo) InsertPayment(ctx context.Context, p gate.NewPayment) (int64, error) {
	qs, err := q(ctx)
	if err != nil {
		return 0, err
	}
	id, err := qs.InsertPayment(ctx, dbgen.InsertPaymentParams{
		Kind: "parking_fee", StayID: pgtype.Int8{Int64: p.StayID, Valid: true}, Method: p.Method, AmountCents: p.AmountCents, Status: "succeeded",
		IdempotencyKey: p.IdempotencyKey, DeviceID: pgtype.Int8{Int64: p.DeviceID, Valid: p.DeviceID != 0},
		UserID: pgtype.Int8{Int64: p.UserID, Valid: p.UserID != 0},
		Now:    ts(p.SucceededAt), SucceededAt: ts(p.SucceededAt),
	})
	if err != nil {
		return 0, fmt.Errorf("gate: insert payment: %w", err)
	}
	return id, nil
}

// SetStayPaid implements gate.Repo.
func (Repo) SetStayPaid(ctx context.Context, lotID, stayID int64, now, exitDeadline time.Time) error {
	qs, err := q(ctx)
	if err != nil {
		return err
	}
	n, err := qs.SetStayPaid(ctx, dbgen.SetStayPaidParams{Now: ts(now), ExitDeadlineAt: ts(exitDeadline), LotID: lotID, ID: stayID})
	return oneRow("set stay paid", stayID, n, err)
}

// ReactivateStay implements gate.Repo.
func (Repo) ReactivateStay(ctx context.Context, lotID, stayID int64, now time.Time) error {
	qs, err := q(ctx)
	if err != nil {
		return err
	}
	n, err := qs.ReactivateStay(ctx, dbgen.ReactivateStayParams{Now: ts(now), LotID: lotID, ID: stayID})
	return oneRow("reactivate stay", stayID, n, err)
}

// MarkStayLost implements gate.Repo. The error never carries the driver's
// text, which could quote the ticket code hash.
func (Repo) MarkStayLost(ctx context.Context, lotID, stayID int64, hash []byte, now time.Time) error {
	qs, err := q(ctx)
	if err != nil {
		return err
	}
	n, err := qs.MarkStayLost(ctx, dbgen.MarkStayLostParams{TicketCodeHash: hash, Now: ts(now), LotID: lotID, ID: stayID})
	if pgErr, ok := errors.AsType[*pgconn.PgError](err); ok {
		return fmt.Errorf("gate: mark stay lost: SQLSTATE %s (%s)", pgErr.Code, pgErr.ConstraintName)
	}
	return oneRow("mark stay lost", stayID, n, err)
}

// oneRow checks a guarded update of a locked stay: exactly one row changes,
// because the caller holds the lock and has checked the status.
func oneRow(op string, stayID, n int64, err error) error {
	if err != nil {
		return fmt.Errorf("gate: %s: %w", op, err)
	}
	if n != 1 {
		return fmt.Errorf("gate: %s %d: %d rows changed", op, stayID, n)
	}
	return nil
}

// CardByHash implements gate.Repo.
func (Repo) CardByHash(ctx context.Context, lotID int64, hash []byte) (gate.Card, error) {
	qs, err := q(ctx)
	if err != nil {
		return gate.Card{}, err
	}
	row, err := qs.GetCardByHash(ctx, dbgen.GetCardByHashParams{LotID: lotID, Hash: hash})
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		return gate.Card{}, gate.ErrNotFound
	case err != nil:
		return gate.Card{}, fmt.Errorf("gate: card: %w", err)
	}
	return gate.Card{ID: row.ID, PublicID: row.PublicID, Revoked: row.Status == "revoked"}, nil
}

// AuthorizeExit implements gate.Repo.
func (Repo) AuthorizeExit(ctx context.Context, lotID, stayID int64, now time.Time) error {
	qs, err := q(ctx)
	if err != nil {
		return err
	}
	n, err := qs.AuthorizeExit(ctx, dbgen.AuthorizeExitParams{Now: ts(now), LotID: lotID, ID: stayID})
	return oneRow("authorize exit", stayID, n, err)
}

// SetStayExited implements gate.Repo.
func (Repo) SetStayExited(ctx context.Context, lotID, stayID int64, now time.Time) error {
	qs, err := q(ctx)
	if err != nil {
		return err
	}
	n, err := qs.SetStayExited(ctx, dbgen.SetStayExitedParams{Now: ts(now), LotID: lotID, ID: stayID})
	return oneRow("set stay exited", stayID, n, err)
}

// ClearExitAuthorization implements gate.Repo.
func (Repo) ClearExitAuthorization(ctx context.Context, lotID, stayID int64, now time.Time) error {
	qs, err := q(ctx)
	if err != nil {
		return err
	}
	n, err := qs.ClearExitAuthorization(ctx, dbgen.ClearExitAuthorizationParams{Now: ts(now), LotID: lotID, ID: stayID})
	return oneRow("clear exit authorization", stayID, n, err)
}

// ReservationStay implements gate.Repo.
func (Repo) ReservationStay(ctx context.Context, lotID, reservationID int64) (gate.Stay, error) {
	qs, err := q(ctx)
	if err != nil {
		return gate.Stay{}, err
	}
	row, err := qs.GetReservationStay(ctx, dbgen.GetReservationStayParams{
		LotID: lotID, ReservationID: pgtype.Int8{Int64: reservationID, Valid: true},
	})
	return reservationStay(row.Stay, row.ReservationUserID, err)
}

// ReservationStayForUpdate implements gate.Repo.
func (Repo) ReservationStayForUpdate(ctx context.Context, lotID, reservationID int64) (gate.Stay, error) {
	qs, err := q(ctx)
	if err != nil {
		return gate.Stay{}, err
	}
	row, err := qs.GetReservationStayForUpdate(ctx, dbgen.GetReservationStayForUpdateParams{
		LotID: lotID, ReservationID: pgtype.Int8{Int64: reservationID, Valid: true},
	})
	return reservationStay(row.Stay, row.ReservationUserID, err)
}

// reservationStay maps a reservation stay row with its reservation's user.
func reservationStay(row dbgen.Stay, userID int64, err error) (gate.Stay, error) {
	s, err := toStay(row, err)
	if err == nil {
		s.ReservationUserID = userID
	}
	return s, err
}

// ReservationUserID implements gate.Repo.
func (Repo) ReservationUserID(ctx context.Context, reservationID int64) (int64, error) {
	qs, err := q(ctx)
	if err != nil {
		return 0, err
	}
	id, err := qs.GetReservationUserID(ctx, reservationID)
	if err != nil {
		return 0, fmt.Errorf("gate: owner of reservation %d: %w", reservationID, err)
	}
	return id, nil
}

// ReopenReservationStay implements gate.Repo.
func (Repo) ReopenReservationStay(ctx context.Context, lotID, stayID int64, now time.Time) error {
	qs, err := q(ctx)
	if err != nil {
		return err
	}
	n, err := qs.ReopenReservationStay(ctx, dbgen.ReopenReservationStayParams{Now: ts(now), LotID: lotID, ID: stayID})
	return oneRow("reopen reservation stay", stayID, n, err)
}

// RefreshAccepted implements gate.Repo.
func (Repo) RefreshAccepted(ctx context.Context, lotID, stayID int64, now time.Time) error {
	qs, err := q(ctx)
	if err != nil {
		return err
	}
	n, err := qs.RefreshStayAccepted(ctx, dbgen.RefreshStayAcceptedParams{Now: ts(now), LotID: lotID, ID: stayID})
	return oneRow("refresh accepted", stayID, n, err)
}

// StayForUpdateByID implements gate.Repo.
func (Repo) StayForUpdateByID(ctx context.Context, lotID, stayID int64) (gate.Stay, error) {
	qs, err := q(ctx)
	if err != nil {
		return gate.Stay{}, err
	}
	return toStay(qs.GetStayForUpdateByID(ctx, dbgen.GetStayForUpdateByIDParams{LotID: lotID, ID: stayID}))
}

// VoidStay implements gate.Repo.
func (Repo) VoidStay(ctx context.Context, lotID, stayID int64, now time.Time) error {
	qs, err := q(ctx)
	if err != nil {
		return err
	}
	n, err := qs.VoidStay(ctx, dbgen.VoidStayParams{Now: ts(now), LotID: lotID, ID: stayID})
	return oneRow("void stay", stayID, n, err)
}

// txLimits are the device transaction limits (design 8.1, M3B-55).
const txLimits = `select set_config('statement_timeout', '2s', true), set_config('lock_timeout', '1s', true)`

// SetTxLimits implements gate.Repo.
func (Repo) SetTxLimits(ctx context.Context) error {
	tx, err := database.MustTx(ctx)
	if err != nil {
		return fmt.Errorf("gate: transaction limits: %w", err)
	}
	if _, err := tx.Exec(ctx, txLimits); err != nil {
		return fmt.Errorf("gate: set transaction limits: %w", err)
	}
	return nil
}

// ForceCloseStay implements gate.Repo.
func (Repo) ForceCloseStay(ctx context.Context, lotID, stayID int64, now time.Time) error {
	qs, err := q(ctx)
	if err != nil {
		return err
	}
	n, err := qs.ForceCloseStay(ctx, dbgen.ForceCloseStayParams{Now: ts(now), LotID: lotID, ID: stayID})
	return oneRow("force-close stay", stayID, n, err)
}

// AdminRead is the Postgres gate.AdminReadRepo. It reads through the
// transaction in the context when there is one, else through the pool.
type AdminRead struct{ pool *pgxpool.Pool }

var _ gate.AdminReadRepo = AdminRead{}

// NewAdminRead returns an AdminRead over pool.
func NewAdminRead(pool *pgxpool.Pool) AdminRead { return AdminRead{pool: pool} }

func optTime(t pgtype.Timestamptz) *time.Time {
	if !t.Valid {
		return nil
	}
	u := t.Time.UTC()
	return &u
}

func optUUID(u pgtype.UUID) *uuid.UUID {
	if !u.Valid {
		return nil
	}
	id := uuid.UUID(u.Bytes)
	return &id
}

func optText(t pgtype.Text) *string {
	if !t.Valid {
		return nil
	}
	return &t.String
}

// nonEmpty is nil for the empty string: the plate query never selects null.
func nonEmpty(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}

// adminStay maps the columns the list and the detail share.
func adminStay(s dbgen.Stay, reservation pgtype.UUID, plate string, card pgtype.UUID) gate.AdminStay {
	return gate.AdminStay{
		ID: s.PublicID, Status: gate.Status(s.Status), CredentialKind: s.CredentialKind, AcceptedAt: s.AcceptedAt.Time.UTC(),
		EnteredAt: optTime(s.EnteredAt), PaidAt: optTime(s.PaidAt), ExitDeadlineAt: optTime(s.ExitDeadlineAt),
		ExitedAt: optTime(s.ExitedAt), VoidedAt: optTime(s.VoidedAt), LostTicket: s.LostTicket, ClosedByAdmin: s.ClosedByAdmin,
		ReservationID: optUUID(reservation), PlateDisplay: nonEmpty(plate), EmployeeCardID: optUUID(card),
	}
}

// ListStays implements gate.AdminReadRepo.
func (r AdminRead) ListStays(ctx context.Context, lotID int64, f gate.StayFilter) ([]gate.AdminStay, error) {
	p := dbgen.ListAdminStaysParams{LotID: lotID, PageSize: int32(f.Limit)}
	if f.Status != "" {
		p.Status = pgtype.Text{String: string(f.Status), Valid: true}
	}
	if f.Credential != "" {
		p.Credential = pgtype.Text{String: f.Credential, Valid: true}
	}
	if f.From != nil {
		p.FromAt = ts(*f.From)
	}
	if f.To != nil {
		p.ToAt = ts(*f.To)
	}
	if f.CardID != 0 {
		p.CardID = pgtype.Int8{Int64: f.CardID, Valid: true}
	}
	if f.After != nil {
		p.AfterAt = ts(f.After.AcceptedAt)
		p.AfterID = pgtype.UUID{Bytes: f.After.PublicID, Valid: true}
	}
	rows, err := dbgen.New(database.Conn(ctx, r.pool)).ListAdminStays(ctx, p)
	if err != nil {
		return nil, fmt.Errorf("gate: admin list stays: %w", err)
	}
	out := make([]gate.AdminStay, len(rows))
	for i, x := range rows {
		out[i] = adminStay(x.Stay, x.ReservationPublicID, x.PlateDisplay, x.CardPublicID)
	}
	return out, nil
}

// StayDetail implements gate.AdminReadRepo.
func (r AdminRead) StayDetail(ctx context.Context, lotID int64, id uuid.UUID) (gate.AdminStayRow, error) {
	qs := dbgen.New(database.Conn(ctx, r.pool))
	x, err := qs.GetAdminStay(ctx, dbgen.GetAdminStayParams{LotID: lotID, PublicID: id})
	if errors.Is(err, pgx.ErrNoRows) {
		return gate.AdminStayRow{}, gate.ErrNotFound
	}
	if err != nil {
		return gate.AdminStayRow{}, fmt.Errorf("gate: admin stay: %w", err)
	}
	stay, err := toStay(x.Stay, nil)
	if err != nil {
		return gate.AdminStayRow{}, err
	}
	out := gate.AdminStayRow{
		AdminStay: adminStay(x.Stay, x.ReservationPublicID, x.PlateDisplay, x.CardPublicID),
		Stay:      stay, EmployeeCode: optText(x.EmployeeCode), Payments: []gate.AdminPayment{},
	}
	pays, err := qs.ListAdminStayPayments(ctx, pgtype.Int8{Int64: x.Stay.ID, Valid: true})
	if err != nil {
		return out, fmt.Errorf("gate: admin stay payments: %w", err)
	}
	for _, p := range pays {
		ap := gate.AdminPayment{
			ID: p.PublicID, Kind: p.Kind, Method: p.Method, AmountCents: p.AmountCents, Status: p.Status,
			CardBrand: optText(p.CardBrand), CardLast4: optText(p.CardLast4), FailureCode: optText(p.FailureCode),
			CreatedAt: p.CreatedAt.Time.UTC(), SucceededAt: optTime(p.SucceededAt),
		}
		if p.Status == "succeeded" || p.Status == "refunded" {
			no := gate.ReceiptNo(p.ID)
			ap.ReceiptNo = &no
		}
		out.Payments = append(out.Payments, ap)
	}
	return out, nil
}
