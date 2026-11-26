package users

import (
	"github.com/google/uuid"

	"context"
	"errors"
	"time"

	"github.com/XYZLZ/MyPark/apps/server/internal/features/auth"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/reservations"
)

// ErrNotFound means the user does not exist or is already deleted.
var ErrNotFound = errors.New("users: not found")

// The reasons of account.deletion_blocked, in the order they are reported
// (contract DELETION_BLOCK_REASONS).
const (
	BlockActiveReservation = "active_reservation"
	BlockPendingPayment    = "pending_payment"
	BlockPendingRefund     = "pending_refund"
)

// ProfileUpdate is a partial profile change. A nil pointer leaves the column
// as it is. Phone is written only when SetPhone is true, and a nil Phone then
// clears it.
type ProfileUpdate struct {
	FirstName, LastName, Locale *string
	SetPhone                    bool
	Phone                       *string
}

// Repo is the persistence port of the users feature. Every method runs in the
// transaction carried by ctx when there is one.
type Repo interface {
	AdminRepo

	// GetProfile returns the live user, or ErrNotFound.
	GetProfile(ctx context.Context, id int64) (auth.UserView, error)
	// UpdateProfile applies u and returns the updated user, or ErrNotFound.
	UpdateProfile(ctx context.Context, id int64, u ProfileUpdate, now time.Time) (auth.UserView, error)
	// AnonymizeProfile replaces the name with "deleted" and clears the phone
	// of a live user. It returns ErrNotFound when there is none.
	AnonymizeProfile(ctx context.Context, id int64, now time.Time) error
	// LockForDelete takes the live user's row FOR UPDATE (C15, C16), before
	// anything else of the account. It returns ErrNotFound when there is none.
	LockForDelete(ctx context.Context, id int64) error
	// DeletionBlockers returns the reasons the account cannot be deleted, in
	// the fixed order active_reservation, pending_payment, pending_refund;
	// nil when there is none. It reads after LockForDelete in the same
	// transaction.
	DeletionBlockers(ctx context.Context, id int64) ([]string, error)
	// SetLegalAcceptance stores the accepted versions, stamped now.
	SetLegalAcceptance(ctx context.Context, id int64, terms, privacy string, now time.Time) error
}

// AdminUser is an admin account as the admin area shows it.
type AdminUser struct {
	ID        int64
	PublicID  uuid.UUID
	Email     string
	FirstName string
	LastName  string
	Status    string
	Locale    string
	CreatedAt time.Time
}

// AdminCursor is the position after the last admin of a page.
type AdminCursor struct {
	At time.Time
	ID int64
}

// AdminRepo is the admin-listing part of the persistence port.
type AdminRepo interface {
	// ListAdmins returns up to limit non-deleted admins, newest first
	// (created_at desc, id desc), strictly after after when it is not nil.
	ListAdmins(ctx context.Context, limit int, after *AdminCursor) ([]AdminUser, error)
}

// Reservations is the reservations feature as the admin user directory uses
// it. *reservations.Service implements it.
type Reservations interface {
	// AdminListForUser returns at most limit of the user's reservations in
	// the lot, newest first. It does not audit.
	AdminListForUser(ctx context.Context, lotID, userID int64, limit int) ([]reservations.AdminReservation, error)
	// CancelForSuspension cancels the user's pending_payment or confirmed
	// reservation in the caller's transaction (C13); the zero value when
	// there is none.
	CancelForSuspension(ctx context.Context, userID int64, now time.Time) (reservations.SuspensionCancel, error)
	// HasLiveReservation reports a pending_payment or confirmed reservation
	// of the user (the C14 re-check).
	HasLiveReservation(ctx context.Context, userID int64) (bool, error)
}
