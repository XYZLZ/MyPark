package monitoring

import (
	"context"
	"errors"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/apperr"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/authz"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/errcodes"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/admin"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/alerts"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/audit"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database/dbgen"
)

// ResolveAlert resolves an open alert of the lot with the admin's note (N4).
// The note follows the reason rules (M4-7) and is stored as the resolution note
// and as the audit reason. It runs in one transaction:
//
//  1. an unlocked read of the alert's kind (404 when unknown or foreign);
//  2. for a sensor_drift alert, the lot's reconciliation_state row is locked
//     and drift_since cleared first, the order of ops.Reconciler (state row,
//     then alert). The next job run restarts the 10-minute timer, so a new
//     alert opens no sooner than 10 minutes later (N5, M4-36);
//  3. the alert row is updated only while open; zero rows answer 409
//     alert.already_resolved and roll back the whole transaction;
//  4. one alert.resolved audit row.
//
// Any other kind locks only the alert row, never a payment or a reservation,
// so it cannot deadlock with the admin refund (preflight F6).
func (s *Service) ResolveAlert(ctx context.Context, p authz.Principal, lotID int64, id uuid.UUID, note string) (AlertDetail, error) {
	if err := admin.Require(p); err != nil {
		return AlertDetail{}, err
	}
	reason, err := admin.ParseReason(note)
	if err != nil {
		return AlertDetail{}, err
	}
	var out AlertDetail
	err = s.tx.InTx(ctx, func(ctx context.Context) error {
		if err := admin.SetTxLimits(ctx); err != nil {
			return err
		}
		q := dbgen.New(database.Conn(ctx, s.pool))

		head, err := q.GetAlertKind(ctx, dbgen.GetAlertKindParams{LotID: lotID, PublicID: id})
		if errors.Is(err, pgx.ErrNoRows) {
			return notFound()
		}
		if err != nil {
			return wrap(err, "get alert kind")
		}
		if alerts.Kind(head.Kind) == alerts.KindSensorDrift {
			if _, err := q.LockReconciliationState(ctx, lotID); err != nil {
				return wrap(err, "lock reconciliation state")
			}
			if err := q.UpsertReconciliationState(ctx, dbgen.UpsertReconciliationStateParams{LotID: lotID}); err != nil {
				return wrap(err, "clear drift")
			}
		}

		row, err := q.ResolveAlert(ctx, dbgen.ResolveAlertParams{
			LotID: lotID, PublicID: id, Note: pgtype.Text{String: reason, Valid: true},
			ResolvedBy: pgtype.Int8{Int64: p.UserID, Valid: true},
			Now:        pgtype.Timestamptz{Time: s.clk.Now(), Valid: true},
		})
		if errors.Is(err, pgx.ErrNoRows) {
			return s.alreadyResolved(ctx, q, lotID, id)
		}
		if err != nil {
			return wrap(err, "resolve alert")
		}

		detail, err := alertRow{row.PublicID, row.Kind, row.Details, row.OpenedAt, row.ResolvedAt,
			row.ResolvedByPublicID, row.ResolvedByEmail}.detail(ctx, q, lotID, row.ResolutionNote)
		if err != nil {
			return err
		}
		after := map[string]any{"state": string(StateResolved), "kind": row.Kind}
		if r := detail.Details["reason"]; r != "" {
			after["reason"] = r
		}
		uid := p.UserID
		if err := s.audit.Record(ctx, audit.Entry{
			Action: audit.AlertResolved, Actor: audit.ActorAdmin, ActorUserID: &uid,
			EntityType: "reconciliation_alert", EntityID: id.String(),
			Before: map[string]any{"state": string(StateOpen)}, After: after, Reason: reason,
		}); err != nil {
			return err
		}
		out = detail
		return nil
	})
	return out, err
}

// alreadyResolved builds the 409 for an alert that was resolved first. The
// caller returns it, which rolls the transaction back.
func (s *Service) alreadyResolved(ctx context.Context, q *dbgen.Queries, lotID int64, id uuid.UUID) error {
	at, err := q.GetAlertResolvedAt(ctx, dbgen.GetAlertResolvedAtParams{LotID: lotID, PublicID: id})
	if err != nil {
		return wrap(err, "get resolved_at")
	}
	e := apperr.Conflict(errcodes.AlertAlreadyResolved)
	if at.Valid {
		e = e.WithDetails(map[string]any{"resolved_at": at.Time.UTC().Format(time.RFC3339)})
	}
	return e
}
