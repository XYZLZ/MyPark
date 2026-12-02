package overflow

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/apperr"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/authz"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/errcodes"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/admin"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/audit"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/auth"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database/dbgen"
)

// Attendant statuses as stored in users.status.
const (
	attendantPending   = "pending_verification"
	attendantSuspended = "suspended"
)

// inviteAttempts is how often an invite transaction runs when a concurrent
// invite of the same address makes its insert fail (the retry then sees the
// other row).
const inviteAttempts = 2

// AttendantInviter is the part of auth the attendant invite uses. auth.Accounts
// satisfies it, wired in cmd/api: overflow reaches auth through this port and
// auth never imports overflow.
type AttendantInviter interface {
	// InviteAttendantTx invites on behalf of the actor inside the caller's
	// transaction, with no retry and no audit row (auth.Accounts).
	InviteAttendantTx(ctx context.Context, actor authz.Principal, placeID int64, in auth.InviteInput) (auth.InviteResult, error)
}

// Attendant is the admin view of an overflow place attendant. Status is
// pending_verification (invited), active or suspended (revoked).
type Attendant struct {
	ID        uuid.UUID `json:"id"`
	Email     string    `json:"email"`
	FirstName string    `json:"first_name"`
	LastName  string    `json:"last_name"`
	Status    string    `json:"status"`
	CreatedAt time.Time `json:"created_at"`
}

// AttendantInviteInput is an invitation. Locale defaults to es-DO; Reason is
// the raw text.
type AttendantInviteInput struct {
	Email, FirstName, LastName, Locale, Reason string
}

// ListAttendants returns every attendant of the place, newest first. A
// retired place still lists its attendants.
func (a *Admin) ListAttendants(ctx context.Context, p authz.Principal, placeID uuid.UUID) ([]Attendant, error) {
	if err := admin.Require(p); err != nil {
		return nil, err
	}
	q := dbgen.New(database.Conn(ctx, a.pool))
	pilot, err := admin.PilotLot(ctx, q)
	if err != nil {
		return nil, err
	}
	pl, err := q.GetOverflowPlace(ctx, dbgen.GetOverflowPlaceParams{PublicID: placeID, LotID: pilot.ID})
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, notFound()
	}
	if err != nil {
		return nil, fmt.Errorf("overflow: get place: %w", err)
	}
	rows, err := q.ListAttendantsOfPlace(ctx, pgInt8(pl.ID))
	if err != nil {
		return nil, fmt.Errorf("overflow: list attendants: %w", err)
	}
	out := make([]Attendant, len(rows))
	for i, r := range rows {
		out[i] = Attendant{
			ID: r.PublicID, Email: r.Email, FirstName: r.FirstName, LastName: r.LastName,
			Status: r.Status, CreatedAt: r.CreatedAt.Time.UTC(),
		}
	}
	return out, nil
}

// InviteAttendant invites an attendant to a live, active place, or re-issues
// the invitation of a pending attendant of the same place; created is false
// for a re-issue. A retired or inactive place is 409
// overflow_pass.place_unavailable, and any other existing account (a pending
// driver registration included: unlike the admin invite there is no takeover)
// is 409 user.email_taken.
//
// Each attempt is one transaction: the place lock (so a concurrent retire
// cannot leave a pending invitee on a retired place), the invite and its one
// audit row. A failed insert aborts its transaction, so this method owns the
// retry and the auth call carries none (preflight F5).
func (a *Admin) InviteAttendant(ctx context.Context, p authz.Principal, placeID uuid.UUID, in AttendantInviteInput) (Attendant, bool, error) {
	if err := admin.Require(p); err != nil {
		return Attendant{}, false, err
	}
	reason, err := admin.ParseReason(in.Reason)
	if err != nil {
		return Attendant{}, false, err
	}
	var (
		res  auth.InviteResult
		err2 error
	)
	for range inviteAttempts {
		res = auth.InviteResult{}
		err2 = a.write(ctx, func(ctx context.Context, q *dbgen.Queries, lotID int64) error {
			cur, err := lock(ctx, q, lotID, placeID)
			if err != nil {
				return err
			}
			if cur.RetiredAt.Valid || !cur.Active {
				return apperr.Conflict(errcodes.OverflowPassPlaceUnavailable)
			}
			res, err = a.inviter.InviteAttendantTx(ctx, p, cur.ID, auth.InviteInput{
				Email: in.Email, FirstName: in.FirstName, LastName: in.LastName, Locale: in.Locale, PlaceName: cur.Name,
			})
			if err != nil {
				return err
			}
			action := audit.AttendantInvitationReissued
			if res.Created {
				action = audit.AttendantInvited
			}
			uid := p.UserID
			return a.audit.Record(ctx, audit.Entry{
				Action: action, Actor: audit.ActorAdmin, ActorUserID: &uid,
				EntityType: "user", EntityID: res.User.PublicID.String(), Reason: reason,
				After: map[string]any{"place_id": cur.PublicID.String()},
			})
		})
		if !errors.Is(err2, auth.ErrEmailTaken) {
			break
		}
	}
	if errors.Is(err2, auth.ErrEmailTaken) {
		return Attendant{}, false, apperr.Conflict(errcodes.UserEmailTaken)
	}
	if err2 != nil {
		return Attendant{}, false, err2
	}
	v := res.User
	return Attendant{
		ID: v.PublicID, Email: v.Email, FirstName: v.FirstName, LastName: v.LastName,
		Status: v.Status, CreatedAt: v.CreatedAt.UTC(),
	}, res.Created, nil
}

// RevokeAttendant suspends a pending or active attendant. The sessions stay
// as they are: the per-request status check answers 403 auth.account_suspended
// and a refresh is refused (D21). A user
// that is not an attendant is 404 attendant.not_found. Revoking a suspended
// attendant answers with it and writes nothing.
func (a *Admin) RevokeAttendant(ctx context.Context, p authz.Principal, userID uuid.UUID, rawReason string) (Attendant, error) {
	if err := admin.Require(p); err != nil {
		return Attendant{}, err
	}
	reason, err := admin.ParseReason(rawReason)
	if err != nil {
		return Attendant{}, err
	}
	var out Attendant
	err = a.write(ctx, func(ctx context.Context, q *dbgen.Queries, _ int64) error {
		row, err := q.LockAttendantByPublicID(ctx, userID)
		if errors.Is(err, pgx.ErrNoRows) {
			return apperr.NotFound(errcodes.AttendantNotFound)
		}
		if err != nil {
			return fmt.Errorf("overflow: lock attendant: %w", err)
		}
		out = Attendant{
			ID: row.PublicID, Email: row.Email, FirstName: row.FirstName, LastName: row.LastName,
			Status: row.Status, CreatedAt: row.CreatedAt.Time.UTC(),
		}
		if row.Status == attendantSuspended {
			return nil
		}
		n, err := q.SuspendAttendant(ctx, dbgen.SuspendAttendantParams{ID: row.ID, Now: a.now()})
		if err != nil {
			return fmt.Errorf("overflow: suspend attendant: %w", err)
		}
		if n != 1 {
			return fmt.Errorf("overflow: attendant %s in status %q cannot be revoked", row.PublicID, row.Status)
		}
		out.Status = attendantSuspended
		uid := p.UserID
		return a.audit.Record(ctx, audit.Entry{
			Action: audit.AttendantRevoked, Actor: audit.ActorAdmin, ActorUserID: &uid,
			EntityType: "user", EntityID: row.PublicID.String(), Reason: reason,
			Before: map[string]any{"status": row.Status}, After: map[string]any{"status": attendantSuspended},
		})
	})
	if err != nil {
		return Attendant{}, err
	}
	return out, nil
}
