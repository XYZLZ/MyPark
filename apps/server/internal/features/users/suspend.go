package users

import (
	"context"
	"errors"
	"fmt"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/apperr"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/authz"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/errcodes"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/admin"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/audit"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/reservations"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database/dbgen"
)

const (
	statusActive    = "active"
	statusSuspended = "suspended"
	// suspendAttempts bounds the C14 retry: a create that commits between
	// the reservation side and the user lock costs one more attempt.
	suspendAttempts = 2
)

// errRetry rolls a suspend attempt back because a live reservation appeared
// after the reservation side ran (C14).
var errRetry = errors.New("users: a live reservation appeared during the suspension")

// SuspendResult is the suspend answer (contract SuspendResult). The ids are
// null when nothing was cancelled or refunded.
type SuspendResult struct {
	User                   AdminUserDetail `json:"user"`
	CancelledReservationID *uuid.UUID      `json:"cancelled_reservation_id"`
	RefundID               *uuid.UUID      `json:"refund_id"`
}

func notSuspendable(role, status string) error {
	return apperr.Conflict(errcodes.UserNotSuspendable).WithDetails(map[string]any{"role": role, "status": status})
}

// Suspend suspends an active driver (M4-30, C12, C13). In one transaction, in
// the global lock order, it cancels the driver's live reservation (the lot,
// the reservation, its slots, payment and refund), then locks the user row,
// sets suspended, revokes every session and writes one user.suspended row.
// A driver already suspended is a 200 with no audit row; any other role or
// status is 409 user.not_suspendable.
//
// A create that commits between the reservation side and the user lock is
// seen by the re-check after the lock: the attempt rolls back and runs once
// more, and that attempt cancels it. A second miss is a 500.
func (d *Directory) Suspend(ctx context.Context, p authz.Principal, lotID int64, id uuid.UUID, rawReason string) (SuspendResult, error) {
	if err := admin.Require(p); err != nil {
		return SuspendResult{}, err
	}
	reason, err := admin.ParseReason(rawReason)
	if err != nil {
		return SuspendResult{}, err
	}
	var out SuspendResult
	for range suspendAttempts {
		err = d.tx.InTx(ctx, func(ctx context.Context) error {
			var err error
			out, err = d.suspendOnce(ctx, p, lotID, id, reason)
			return err
		})
		if !errors.Is(err, errRetry) {
			break
		}
	}
	if errors.Is(err, errRetry) {
		return SuspendResult{}, fmt.Errorf("users: suspend %s after %d attempts: %w", id, suspendAttempts, err)
	}
	if err != nil {
		return SuspendResult{}, err
	}
	return out, nil
}

func (d *Directory) suspendOnce(ctx context.Context, p authz.Principal, lotID int64, id uuid.UUID, reason string) (SuspendResult, error) {
	if err := admin.SetTxLimits(ctx); err != nil {
		return SuspendResult{}, err
	}
	q := dbgen.New(database.Conn(ctx, d.pool))
	u, err := q.GetAdminUser(ctx, id)
	if errors.Is(err, pgx.ErrNoRows) {
		return SuspendResult{}, apperr.NotFound(errcodes.UserNotFound)
	}
	if err != nil {
		return SuspendResult{}, fmt.Errorf("users: get admin user: %w", err)
	}
	switch {
	case u.Role == roleDriver && u.Status == statusSuspended:
		return d.suspendResult(ctx, lotID, id, reservations.SuspensionCancel{})
	case u.Role != roleDriver || u.Status != statusActive:
		return SuspendResult{}, notSuspendable(u.Role, u.Status)
	}

	cancelled, err := d.res.CancelForSuspension(ctx, u.ID, d.clk.Now())
	if err != nil {
		return SuspendResult{}, err
	}
	locked, err := q.LockUserForAdmin(ctx, u.ID)
	if err != nil {
		return SuspendResult{}, fmt.Errorf("users: lock user: %w", err)
	}
	switch {
	case locked.Status == statusSuspended && cancelled.ReservationID != uuid.Nil:
		// Another suspension won the lock; undo this cancel and answer as
		// the no-op the next attempt finds.
		return SuspendResult{}, errRetry
	case locked.Status == statusSuspended:
		return d.suspendResult(ctx, lotID, id, cancelled)
	case locked.Status != statusActive:
		return SuspendResult{}, notSuspendable(locked.Role, locked.Status)
	}
	// A new statement after the lock: it sees a create that committed while
	// this transaction waited for the user row.
	live, err := d.res.HasLiveReservation(ctx, u.ID)
	if err != nil {
		return SuspendResult{}, err
	}
	if live {
		return SuspendResult{}, errRetry
	}

	now := d.clk.Now()
	n, err := q.SetUserStatus(ctx, dbgen.SetUserStatusParams{
		ID: u.ID, Status: statusSuspended, FromStatus: statusActive, Now: pgtype.Timestamptz{Time: now, Valid: true},
	})
	if err != nil {
		return SuspendResult{}, fmt.Errorf("users: suspend user: %w", err)
	}
	if n != 1 {
		return SuspendResult{}, fmt.Errorf("users: suspend user %s: %d rows changed", id, n)
	}
	if err := d.accounts.RevokeForSuspension(ctx, u.ID); err != nil {
		return SuspendResult{}, err
	}
	after := map[string]any{"status": statusSuspended}
	if cancelled.ReservationID != uuid.Nil {
		after["cancelled_reservation_id"] = cancelled.ReservationID.String()
	}
	if cancelled.RefundID != uuid.Nil {
		after["refund_id"] = cancelled.RefundID.String()
	}
	uid := p.UserID
	if err := d.audit.Record(ctx, audit.Entry{
		Action: audit.UserSuspended, Actor: audit.ActorAdmin, ActorUserID: &uid,
		EntityType: userEntity, EntityID: id.String(), Reason: reason,
		Before: map[string]any{"status": statusActive}, After: after,
	}); err != nil {
		return SuspendResult{}, err
	}
	return d.suspendResult(ctx, lotID, id, cancelled)
}

// suspendResult reads the detail without auditing it (F17) and adds what the
// suspension cancelled.
func (d *Directory) suspendResult(ctx context.Context, lotID int64, id uuid.UUID, c reservations.SuspensionCancel) (SuspendResult, error) {
	detail, err := d.detail(ctx, lotID, id)
	if err != nil {
		return SuspendResult{}, err
	}
	out := SuspendResult{User: detail}
	if c.ReservationID != uuid.Nil {
		rid := c.ReservationID
		out.CancelledReservationID = &rid
	}
	if c.RefundID != uuid.Nil {
		fid := c.RefundID
		out.RefundID = &fid
	}
	return out, nil
}

// Reactivate makes a suspended driver active again (M4-30, C12) and writes
// one user.reactivated row. Reservations the suspension cancelled stay
// cancelled, and its revoked sessions stay revoked. An active driver is a 200
// with no audit row; any other role or status is 409 user.not_suspendable.
func (d *Directory) Reactivate(ctx context.Context, p authz.Principal, lotID int64, id uuid.UUID, rawReason string) (AdminUserDetail, error) {
	if err := admin.Require(p); err != nil {
		return AdminUserDetail{}, err
	}
	reason, err := admin.ParseReason(rawReason)
	if err != nil {
		return AdminUserDetail{}, err
	}
	var out AdminUserDetail
	err = d.tx.InTx(ctx, func(ctx context.Context) error {
		if err := admin.SetTxLimits(ctx); err != nil {
			return err
		}
		q := dbgen.New(database.Conn(ctx, d.pool))
		u, err := q.GetAdminUser(ctx, id)
		if errors.Is(err, pgx.ErrNoRows) {
			return apperr.NotFound(errcodes.UserNotFound)
		}
		if err != nil {
			return fmt.Errorf("users: get admin user: %w", err)
		}
		locked, err := q.LockUserForAdmin(ctx, u.ID)
		if err != nil {
			return fmt.Errorf("users: lock user: %w", err)
		}
		switch {
		case locked.Role == roleDriver && locked.Status == statusActive:
		case locked.Role != roleDriver || locked.Status != statusSuspended:
			return notSuspendable(locked.Role, locked.Status)
		default:
			n, err := q.SetUserStatus(ctx, dbgen.SetUserStatusParams{
				ID: u.ID, Status: statusActive, FromStatus: statusSuspended, Now: pgtype.Timestamptz{Time: d.clk.Now(), Valid: true},
			})
			if err != nil {
				return fmt.Errorf("users: reactivate user: %w", err)
			}
			if n != 1 {
				return fmt.Errorf("users: reactivate user %s: %d rows changed", id, n)
			}
			uid := p.UserID
			if err := d.audit.Record(ctx, audit.Entry{
				Action: audit.UserReactivated, Actor: audit.ActorAdmin, ActorUserID: &uid,
				EntityType: userEntity, EntityID: id.String(), Reason: reason,
				Before: map[string]any{"status": statusSuspended}, After: map[string]any{"status": statusActive},
			}); err != nil {
				return err
			}
		}
		out, err = d.detail(ctx, lotID, id)
		return err
	})
	if err != nil {
		return AdminUserDetail{}, err
	}
	return out, nil
}
