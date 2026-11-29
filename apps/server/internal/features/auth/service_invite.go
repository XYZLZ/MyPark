package auth

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"maps"

	"github.com/google/uuid"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/apperr"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/authz"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/errcodes"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/secret"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/audit"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/notifications"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database"
)

// InviteInput is an admin or attendant invitation. Locale defaults to es-DO.
// PlaceName is the overflow place named in an attendant invitation email and
// is ignored for an admin.
type InviteInput struct {
	Email, FirstName, LastName, Locale, PlaceName string
}

// InviteResult is the invited account. Created is false when an existing
// invitee got a fresh code.
type InviteResult struct {
	User    UserView
	Created bool
}

// CreateInvitedAdmin implements Accounts.
func (a accounts) CreateInvitedAdmin(ctx context.Context, actor authz.Principal, in InviteInput) (InviteResult, error) {
	s := a.s
	if !actor.Is(authz.RoleAdmin) {
		return InviteResult{}, apperr.Forbidden(errcodes.AuthForbidden)
	}
	in.Email = NormalizeEmail(in.Email)
	in.Locale = cmp.Or(in.Locale, defaultLocale)
	var res InviteResult
	var err error
	// A concurrent invite of the same address makes the insert fail once; the
	// retry then sees the other row and takes the reissue path.
	for range 2 {
		res = InviteResult{}
		err = s.d.Tx.InTx(ctx, func(ctx context.Context) error {
			var err error
			res, err = s.inviteAdmin(ctx, actor, NewAdmin{
				Email: in.Email, FirstName: in.FirstName, LastName: in.LastName, Locale: in.Locale,
				Now: s.d.Clock.Now(),
			})
			return err
		})
		if !errors.Is(err, ErrEmailTaken) {
			break
		}
	}
	if errors.Is(err, ErrEmailTaken) {
		return InviteResult{}, apperr.Conflict(errcodes.UserEmailTaken)
	}
	return res, err
}

func (s *Service) inviteAdmin(ctx context.Context, actor authz.Principal, a NewAdmin) (InviteResult, error) {
	u, found, err := s.d.Repo.LockUserByEmail(ctx, a.Email)
	if err != nil {
		return InviteResult{}, err
	}
	var (
		action string
		meta   map[string]any
		res    InviteResult
	)
	switch {
	case !found:
		if u, err = s.d.Repo.InsertInvitedAdmin(ctx, a); err != nil {
			return InviteResult{}, err
		}
		action, meta, res.Created = audit.AdminCreated, map[string]any{"role": RoleAdmin}, true
	case u.Role == RoleAdmin && u.Status == StatusPending:
		// OC-39: the invitee already exists; only the code is renewed.
		action = audit.AdminInvitationReissued
	case u.Role == RoleDriver && u.Status == StatusPending:
		// OC-39: an unverified registration never proved ownership of the
		// address, so it cannot block an invite.
		ok, err := s.d.Repo.TakeOverPendingDriver(ctx, u.ID, a)
		if err != nil {
			return InviteResult{}, err
		}
		if !ok {
			return InviteResult{}, ErrEmailTaken
		}
		now := s.d.Clock.Now()
		for _, p := range []Purpose{PurposeVerifyEmail, PurposeResetPassword} {
			if err := s.d.Repo.ConsumeLiveCodes(ctx, u.ID, p, now); err != nil {
				return InviteResult{}, err
			}
		}
		u.Role, u.Locale = RoleAdmin, a.Locale
		action = audit.AdminCreated
		meta, res.Created = map[string]any{"role": RoleAdmin, audit.MetaReplacedPendingDriver: true}, true
	default:
		return InviteResult{}, apperr.Conflict(errcodes.UserEmailTaken)
	}
	// The stored row is the source of truth for the greeting: a re-issue
	// leaves the invitee's details as they were.
	if res.User, err = s.d.Repo.GetUserView(ctx, u.ID); err != nil {
		return InviteResult{}, err
	}
	if err := s.sendInvite(ctx, u, res.User, notifications.TplAdminInvite, nil); err != nil {
		return InviteResult{}, err
	}
	actorID := actor.UserID
	err = s.d.Audit.Record(ctx, audit.Entry{
		Action: action, Actor: audit.ActorAdmin, ActorUserID: &actorID,
		EntityType: "user", EntityID: u.PublicID.String(), After: meta,
	})
	if err != nil {
		return InviteResult{}, fmt.Errorf("auth: audit %s: %w", action, err)
	}
	return res, nil
}

// InviteAttendantTx implements Accounts. It runs in the caller's transaction
// and has no retry of its own: a failed insert aborts that transaction, so the
// caller owns the retry loop (see overflow.Admin.InviteAttendant). It writes
// no audit row; the caller records the one row that carries the reason.
func (a accounts) InviteAttendantTx(ctx context.Context, actor authz.Principal, placeID int64, in InviteInput) (InviteResult, error) {
	s := a.s
	if !actor.Is(authz.RoleAdmin) {
		return InviteResult{}, apperr.Forbidden(errcodes.AuthForbidden)
	}
	if _, err := database.MustTx(ctx); err != nil {
		return InviteResult{}, err
	}
	in.Email = NormalizeEmail(in.Email)
	in.Locale = cmp.Or(in.Locale, defaultLocale)
	n := NewAdmin{Email: in.Email, FirstName: in.FirstName, LastName: in.LastName, Locale: in.Locale, Now: s.d.Clock.Now()}
	u, found, err := s.d.Repo.LockUserByEmail(ctx, n.Email)
	if err != nil {
		return InviteResult{}, err
	}
	var res InviteResult
	switch {
	case !found:
		if u, err = s.d.Repo.InsertInvitedAttendant(ctx, n, placeID); err != nil {
			return InviteResult{}, err
		}
		res.Created = true
	case u.Role == RoleAttendant && u.Status == StatusPending && u.AttendantPlaceID == placeID:
		// The invitee already exists at this place; only the code is renewed.
	default:
		// Any other account, a pending driver registration included, is
		// refused. Unlike the admin invite (OC-39) there is no takeover.
		return InviteResult{}, apperr.Conflict(errcodes.UserEmailTaken)
	}
	// The stored row is the source of truth for the greeting.
	if res.User, err = s.d.Repo.GetUserView(ctx, u.ID); err != nil {
		return InviteResult{}, err
	}
	err = s.sendInvite(ctx, u, res.User, notifications.TplAttendantInvite, map[string]string{"place_name": in.PlaceName})
	if err != nil {
		return InviteResult{}, err
	}
	return res, nil
}

// sendInvite issues the 48 h admin_invite code, consuming the live one, and
// enqueues the invitation email (tpl) in the invitee's locale. extra adds the
// template data keys of an attendant invitation.
func (s *Service) sendInvite(ctx context.Context, u UserRow, v UserView, tpl notifications.Template, extra map[string]string) error {
	code, codeID, err := s.issueCode(ctx, u, PurposeAdminInvite, InviteTTL)
	if err != nil {
		return err
	}
	data := map[string]string{"code": code, "first_name": v.FirstName}
	maps.Copy(data, extra)
	uid := u.ID
	err = s.d.Notify.Enqueue(ctx, notifications.Email{
		Template:  tpl,
		Locale:    u.Locale,
		To:        v.Email,
		UserID:    &uid,
		Data:      data,
		DedupeKey: fmt.Sprintf("%s:%d", tpl, codeID),
	})
	if err != nil {
		return fmt.Errorf("auth: enqueue %s: %w", tpl, err)
	}
	return nil
}

// AcceptInvitation sets the password of the pending admin or attendant
// invitee whose emailed code is code and activates the account (OC-19). It
// accepts only role 'admin' or 'attendant' rows in pending_verification; any other row, an unknown
// address and a wrong code are all the same auth.code_invalid (OC-38).
func (s *Service) AcceptInvitation(ctx context.Context, email string, code, password secret.String) error {
	email = NormalizeEmail(email)
	// Hash before the transaction so no connection waits on the argon2id
	// semaphore. It also keeps timing identical on the failing paths.
	hash, err := hashPassword(ctx, s.d.Hasher, password)
	if err != nil {
		return err
	}
	accepted := false
	// Commit first: a wrong code still persists its attempt count.
	err = s.d.Tx.InTx(ctx, func(ctx context.Context) error {
		u, found, err := s.d.Repo.LockPendingInviteeByEmail(ctx, email)
		if err != nil {
			return err
		}
		if !found {
			// Same work shape against no row.
			_, err := s.checkCode(ctx, 0, uuid.Nil, PurposeAdminInvite, code.Reveal())
			return err
		}
		ok, err := s.checkCode(ctx, u.ID, u.PublicID, PurposeAdminInvite, code.Reveal())
		if err != nil || !ok {
			return err
		}
		now := s.d.Clock.Now()
		activated, err := s.d.Repo.ActivateInvitee(ctx, u.ID, hash, now)
		if err != nil {
			return err
		}
		if !activated {
			return errors.New("auth: locked invitee is no longer a pending invitee")
		}
		uid := u.ID
		action := audit.AdminInvitationAccepted
		if u.Role == RoleAttendant {
			action = audit.AttendantInvitationAccepted
		}
		if err := s.recordAudit(ctx, audit.Entry{
			Action: action, Actor: audit.ActorUser, ActorUserID: &uid,
			EntityType: "user", EntityID: u.PublicID.String(),
		}); err != nil {
			return err
		}
		accepted = true
		return nil
	})
	if err != nil {
		return err
	}
	if !accepted {
		return apperr.Invalid(errcodes.AuthCodeInvalid)
	}
	return nil
}
