package reservations

import (
	"context"
	"errors"
	"time"

	"github.com/google/uuid"

	"github.com/XYZLZ/MyPark/apps/server/internal/features/availability"
)

// Repository errors the service maps to API errors.
var (
	// ErrNotFound means the lot or the vehicle does not exist for the caller.
	ErrNotFound = errors.New("reservations: not found")
	// ErrNoPolicy means the lot has no policy version in force.
	ErrNoPolicy = errors.New("reservations: no policy version")
	// ErrActiveExists means the driver already has an active reservation.
	ErrActiveExists = errors.New("reservations: active reservation exists")
)

// Lot is the lot as the create and quote checks read it.
type Lot struct {
	ID           int64
	PublicID     uuid.UUID
	Closed       bool
	Capacity     int
	OutOfService int
}

// VehicleRef is a live vehicle of the caller.
type VehicleRef struct {
	ID           int64
	PublicID     uuid.UUID
	PlateDisplay string
	Make         string
	Model        string
	Color        string
}

// BookingUser is the create's own user row, read under its share lock.
type BookingUser struct {
	Status  string
	Deleted bool
}

// NewReservation is a reservation to insert as pending_payment.
type NewReservation struct {
	UserID, VehicleID, LotID         int64
	Arrival                          time.Time
	Window                           Window
	FeeCents                         int64
	TariffVersionID, PolicyVersionID int64
	PaymentDueAt, Now                time.Time
	// Accessible is stored as accessible_requested.
	Accessible bool
}

// Row is a stored reservation as the insert returns it.
type Row struct {
	ID           int64
	PublicID     uuid.UUID
	Arrival      time.Time
	Status       Status
	FeeCents     int64
	PaymentDueAt time.Time
	CreatedAt    time.Time
}

// Repo is the storage port. Every method runs on the transaction carried by
// the context, or on the pool when there is none.
type Repo interface {
	ReadRepo
	ExpiryRepo
	AdminRepo
	ReopenRepo
	// SetTxLimits applies the driver-API lock and statement timeouts (M3B-55)
	// to the current transaction.
	SetTxLimits(ctx context.Context) error
	// LotForReservation is an unlocked read; ErrNotFound when unknown.
	LotForReservation(ctx context.Context, lotPublicID uuid.UUID) (Lot, error)
	// LockLotForBooking is LotForReservation with the lot row FOR SHARE, the
	// create's first lock (plan P2); ErrNotFound when unknown.
	LockLotForBooking(ctx context.Context, lotPublicID uuid.UUID) (Lot, error)
	// ClosureOverlaps reports a live closure of the lot overlapping w.
	ClosureOverlaps(ctx context.Context, lotID int64, w Window) (bool, error)
	// OverlappingLive lists, unlocked and ascending, the pending_payment and
	// confirmed reservations whose hold window overlaps [start, end); a nil
	// end is unbounded.
	OverlappingLive(ctx context.Context, lotID int64, start time.Time, end *time.Time) ([]int64, error)
	// SetClosureRefundReason records facility_closed on a reservation a
	// closure cancelled without a reason (plan P14). Fenced.
	SetClosureRefundReason(ctx context.Context, id int64, now time.Time) error
	// PolicyAt returns the policy in force at now, or ErrNoPolicy.
	PolicyAt(ctx context.Context, lotID int64, now time.Time) (Policy, error)
	// VehicleForShare reads a live vehicle of the user with FOR SHARE;
	// ErrNotFound when it is not theirs or is deleted.
	VehicleForShare(ctx context.Context, userID int64, vehiclePublicID uuid.UUID) (VehicleRef, error)
	// BlockedUntil is the end of the no-show block, or the zero time.
	BlockedUntil(ctx context.Context, userID int64) (time.Time, error)
	// HasActive reports a pending_payment or confirmed reservation.
	HasActive(ctx context.Context, userID int64) (bool, error)
	// LockUserForBooking takes the user row FOR SHARE (C14, C15); ErrNotFound
	// when there is none.
	LockUserForBooking(ctx context.Context, userID int64) (BookingUser, error)
	// LiveOfUser is an unlocked read of the user's pending_payment or
	// confirmed reservation (ForApply's fields); ErrNotFound when none.
	LiveOfUser(ctx context.Context, userID int64) (ApplyRow, error)
	// Insert maps the one-active-per-user index to ErrActiveExists.
	Insert(ctx context.Context, n NewReservation) (Row, error)
	// EnsureAndLockSlots creates the missing slot rows of the window and
	// locks them in ascending slot_start order (design 8.3, M3B-14). It
	// returns each slot's held count.
	EnsureAndLockSlots(ctx context.Context, lotID int64, w Window) ([]int, error)
	// AccessibleShortfall returns the live, in-service accessible spaces of the
	// lot minus the accessible demand overlapping w (confirmed, checked-in and
	// unexpired pending_payment reservations), excluding reservationID. The
	// caller refuses the booking when free <= 0 (design D5).
	AccessibleShortfall(ctx context.Context, lotID, reservationID int64, w Window, now time.Time) (free int, err error)
	// IncSlots and DecSlots move held by one over the window's slots.
	IncSlots(ctx context.Context, lotID int64, w Window) error
	DecSlots(ctx context.Context, lotID int64, w Window) error
	// SlotLoads is an unlocked read for the quote; missing slots are absent.
	SlotLoads(ctx context.Context, lotID int64, w Window) ([]int, error)

	// ForApply is an unlocked read by internal id; ErrNotFound when unknown.
	ForApply(ctx context.Context, id int64) (ApplyRow, error)
	// LockForApply reads the reservation with FOR UPDATE.
	LockForApply(ctx context.Context, id int64) (ApplyRow, error)
	// Confirm moves a pending_payment reservation to confirmed with a new QR nonce.
	// space is the chosen space (nil when none was free) and waitingSince the
	// start of the waiting state (nil unless there is no space and the window is
	// open); at most one of the two is set (D4).
	Confirm(ctx context.Context, id int64, nonce [16]byte, now time.Time, space *int64, waitingSince *time.Time) error
	// LockSpaceAssignment takes the lot's transaction-scoped advisory lock that
	// serializes every choice of a space (D3). Call it after the reservation row
	// lock and before PickSpace.
	LockSpaceAssignment(ctx context.Context, lotID int64) error
	// PickSpace returns the first space in map order the input allows (D2); ok
	// is false when there is none. Call it under LockSpaceAssignment.
	PickSpace(ctx context.Context, in PickInput) (Assignment, bool, error)
	// OpenSpaceUnassignedAlert opens the staff alert of a reservation that waits
	// for a space, once per reservation (an open one makes it a no-op). reason is
	// no_space or no_accessible_space.
	OpenSpaceUnassignedAlert(ctx context.Context, lotID int64, reservationPublicID uuid.UUID, reason string, now time.Time) error
	// ListGuardCandidates lists, unlocked and ascending after afterID, the ids of
	// the confirmed reservations the assigned-space guard may act on at now (D7).
	// The debounce and gap cutoffs come from GuardCutoffs(now).
	ListGuardCandidates(ctx context.Context, now time.Time, afterID int64, limit int) ([]int64, error)
	// ListGuardCandidatesForSpace lists that space's (c) to (f) rows plus the
	// lot's (a) and (b) rows, ascending.
	ListGuardCandidatesForSpace(ctx context.Context, lotID int64, code string, now time.Time) ([]int64, error)
	// LockGuardCandidate locks one candidate FOR UPDATE SKIP LOCKED and
	// re-checks the candidate predicate; ok is false when it is gone, no longer
	// a candidate, or held by someone else.
	LockGuardCandidate(ctx context.Context, id int64, now time.Time) (GuardRow, bool, error)
	// SetSpace writes the three space columns of a confirmed reservation exactly
	// as given (space, waitingSince, assignedAt; nil stores null). Fenced on confirmed.
	SetSpace(ctx context.Context, id int64, space *int64, waitingSince, assignedAt *time.Time, now time.Time) error
	// ResolveSpaceUnassignedAlert resolves the open space_unassigned alert of a
	// reservation with resolved_by null; ok is false when none was open.
	ResolveSpaceUnassignedAlert(ctx context.Context, reservationPublicID uuid.UUID, note string, now time.Time) (bool, error)
	// ResolveStaleSpaceAlerts resolves the open space_unassigned alerts whose
	// reservation is no longer confirmed, and returns how many.
	ResolveStaleSpaceAlerts(ctx context.Context, now time.Time) (int, error)
	// ExpireUnpaidLate moves a pending_payment reservation to expired_unpaid
	// with the given refund reason (late success, design 9.4); "" stores null.
	ExpireUnpaidLate(ctx context.Context, id int64, refundReason string, now time.Time) error
	// Cancel moves a pending_payment or confirmed reservation to cancelled by
	// the given actor; refundReason "" stores null. Fenced on those statuses.
	Cancel(ctx context.Context, id int64, cancelledBy, refundReason string, now time.Time) error
	// QRData reads what the QR token is built from; ErrNotFound when it is not the user's.
	QRData(ctx context.Context, userID int64, id uuid.UUID) (QRData, error)
	// LockLot takes the lot_occupancy row FOR UPDATE (first in the lock order).
	LockLot(ctx context.Context, lotID int64) error
	// BumpLot raises the lot version and notifies lot_changed (design 8.2), then
	// the layout (NotifyReserved): a hold change can change which spaces are
	// reserved. The caller holds the lot lock.
	BumpLot(ctx context.Context, lotID int64, now time.Time) error
	// NotifyReserved notifies space_layout_changed, so streams send a full
	// spaces frame. For the paths that change the reserved flag without
	// BumpLot: check-in, void restore, late entry pass, unadmitted cancel.
	NotifyReserved(ctx context.Context, lotID int64) error
	// UserContact is the recipient of the user's emails. ok is false when the
	// account was deleted (or is gone): there is no one to write to.
	UserContact(ctx context.Context, userID int64) (c Contact, ok bool, err error)

	// ForQR is the QR entry's unlocked lookup of the lot's reservation
	// (ID, PublicID and Nonce only); ErrNotFound when the lot has none.
	ForQR(ctx context.Context, lotID int64, publicID uuid.UUID) (EntryRow, error)
	// LockForEntry locks the lot's reservation FOR UPDATE; ErrNotFound when unknown.
	LockForEntry(ctx context.Context, lotID, id int64) (EntryRow, error)
	// CheckIn moves a confirmed reservation to checked_in at now. Fenced on confirmed.
	CheckIn(ctx context.Context, id int64, now time.Time) error
	// UndoCheckIn moves a checked_in reservation back to confirmed, clearing
	// checked_in_at (M3B-60). Fenced on checked_in.
	UndoCheckIn(ctx context.Context, id int64, now time.Time) error
	// Complete moves a checked_in reservation to completed at now (the exit
	// pass of its stay). Fenced on checked_in.
	Complete(ctx context.Context, id int64, now time.Time) error
}

// Availability is the public availability the no-space-now check reads
// (M3B-20).
type Availability interface {
	Snapshot(ctx context.Context, lotID int64) (availability.Snapshot, error)
}

// Record is a stored reservation with its vehicle and lot, as the read and
// change paths load it.
type Record struct {
	RowID     int64
	VehicleID int64
	View
}

// Cursor is the keyset position after the last reservation of a page.
type Cursor struct {
	ArrivalAt time.Time
	PublicID  uuid.UUID
}

// ListFilter selects one page of a driver's reservations, newest arrival first.
type ListFilter struct {
	// Scope is "" (every status), "active" or "past".
	Scope string
	After *Cursor
	Limit int
}

// ReadRepo is the part of the storage port behind the read and change use
// cases. Like Repo, every method runs on the context transaction.
type ReadRepo interface {
	// Get reads one reservation of the user, or ErrNotFound.
	Get(ctx context.Context, userID int64, id uuid.UUID) (Record, error)
	// Lock is Get with the reservation locked for update.
	Lock(ctx context.Context, userID int64, id uuid.UUID) (Record, error)
	// List returns at most f.Limit reservations of the user.
	List(ctx context.Context, userID int64, f ListFilter) ([]Record, error)
	// SetVehicle points the reservation at another vehicle.
	SetVehicle(ctx context.Context, id, vehicleID int64, now time.Time) error
}

// ApplyRow is the part of a reservation Apply decides from, keyed by its
// internal id (the payment knows the reservation by id, not by owner).
type ApplyRow struct {
	ID       int64
	PublicID uuid.UUID
	UserID   int64
	LotID    int64
	Status   Status
	Window   Window

	// Set by the due-row locks of the expiry jobs only.
	PolicyVersionID int64

	// ReopenedAt is set by LockDueNoShow only: when an arrival exception
	// reopened the reservation, nil otherwise (D7).
	ReopenedAt *time.Time

	// Set by LockForApply (and the due-row locks): what the emails show.
	ArrivalAt    time.Time
	FeeCents     int64
	PlateDisplay string

	// Set by LockForApply only; "" when null.
	CancelledBy  string
	RefundReason string

	// Set by ForApply and LockForApply: the space state (design D1). SpaceID is
	// nil without a space; SpaceWaitingSince is set only while SpaceID is nil.
	Accessible        bool
	SpaceID           *int64
	SpaceAssignedAt   *time.Time
	SpaceWaitingSince *time.Time
}

// GuardRow is a candidate of the assigned-space guard, locked: the apply row
// (with ArrivalAt and the space columns) plus why it is a candidate and the
// code of the space it holds.
type GuardRow struct {
	ApplyRow
	// Reason is the audit reason of a change: initial, space_freed, retired,
	// kind_changed, out_of_service or occupied.
	Reason string
	// SpaceCode is the held space's code, "" without one.
	SpaceCode string
}

// QRData is what a reservation's QR token is built from.
type QRData struct {
	PublicID uuid.UUID
	Status   Status
	Nonce    []byte
	Window   Window
}

// Contact is the recipient of a user's emails.
type Contact struct{ Email, Locale string }

// EntryRow is a reservation as the QR entry reads it. Nonce is nil before
// confirmation.
type EntryRow struct {
	ID, UserID, LotID, TariffVersionID int64
	PublicID                           uuid.UUID
	Status                             Status
	Nonce                              []byte
	SpaceID                            *int64 // the assigned space, nil without one
	Window                             Window
}

// ExpiryRepo is the part of the storage port behind the worker's expiry
// jobs (design 12).
type ExpiryRepo interface {
	// ListDueUnpaid and ListDueNoShows are unlocked reads of the ids still to
	// expire at now, ascending, after afterID (a keyset, so rows a run skips
	// never hold the next page back).
	ListDueUnpaid(ctx context.Context, now time.Time, afterID int64, limit int) ([]int64, error)
	ListDueNoShows(ctx context.Context, now time.Time, afterID int64, limit int) ([]int64, error)
	// LockDueUnpaid and LockDueNoShow lock one candidate FOR UPDATE SKIP
	// LOCKED and re-check its predicates; ok is false when it is gone, no
	// longer due, or held by someone else. The row carries PolicyVersionID.
	LockDueUnpaid(ctx context.Context, id int64, now time.Time) (ApplyRow, bool, error)
	LockDueNoShow(ctx context.Context, id int64, now time.Time) (ApplyRow, bool, error)
	// ExpireNoShow moves a confirmed reservation to expired_no_show. Fenced.
	ExpireNoShow(ctx context.Context, id int64, now time.Time) error
	// CountNoShows counts the user's expired_no_show reservations whose
	// expired_at is within windowDays of now.
	CountNoShows(ctx context.Context, userID int64, now time.Time, windowDays int) (int, error)
	// BlockUser sets reservation_blocked_until to the later of its current
	// value and now + blockDays, and returns the result.
	BlockUser(ctx context.Context, userID int64, now time.Time, blockDays int) (time.Time, error)
	// PolicyByID reads a captured policy version; only the no-show fields are set.
	PolicyByID(ctx context.Context, id int64) (Policy, error)
	// ListDueReminders lists the confirmed reservations to remind at now, ascending
	// by id after afterID: arrival within 30 minutes, booked at least 30 minutes
	// ahead, and no reminder in the outbox yet (M3B-41).
	ListDueReminders(ctx context.Context, now time.Time, afterID int64, limit int) ([]ReminderRow, error)
}

// ReminderRow is a reservation due a reminder email.
type ReminderRow struct {
	ID, UserID int64
	PublicID   uuid.UUID
	ArrivalAt  time.Time
	Window     Window
	// The space held at send time; empty when the reservation has none.
	SpaceCode, LevelCode, LevelName, BlockName string
}

// AdminRepo is the part of the storage port behind the admin reads and the
// admin cancel. Like Repo,
// every method runs on the context transaction, or on the pool without one.
type AdminRepo interface {
	// AdminList returns at most q.Limit reservations of the lot, newest first.
	AdminList(ctx context.Context, lotID int64, q AdminQuery) ([]AdminReservation, error)
	// AdminListForUser returns at most limit reservations of the lot owned by
	// the user, newest first.
	AdminListForUser(ctx context.Context, lotID, userID int64, limit int) ([]AdminReservation, error)
	// AdminDetail reads one reservation of the lot with its payments, refunds
	// and stay times; ErrNotFound when the lot has no such reservation.
	AdminDetail(ctx context.Context, lotID int64, id uuid.UUID) (AdminReservationDetailRow, error)
	// ListArrivalExceptions returns at most q.Limit arrival exceptions of the
	// lot, newest first.
	ListArrivalExceptions(ctx context.Context, lotID int64, q ArrivalExceptionQuery) ([]ArrivalExceptionView, error)
	// InLot is an unlocked read of the lot's reservation (ForApply's fields);
	// ErrNotFound when the lot has none.
	InLot(ctx context.Context, lotID int64, id uuid.UUID) (ApplyRow, error)
	// LockInLot is LockForApply by lot and public id; ErrNotFound when the
	// lot has none.
	LockInLot(ctx context.Context, lotID int64, id uuid.UUID) (ApplyRow, error)
}

// ErrSpaceTaken means the exclusion constraint of one space, one active
// reservation refused a space write: another reservation holds an overlapping
// window on it. The chooser prevents it under the assignment lock; this is the
// backstop, so the caller answers a domain error rather than a 500.
var ErrSpaceTaken = errors.New("reservations: space taken")

// ReopenRow is the locked reservation of an arrival exception: the apply row
// (PolicyVersionID, ArrivalAt, PlateDisplay and Accessible are set) plus the
// time it expired, nil unless it is expired_no_show.
type ReopenRow struct {
	ApplyRow
	ExpiredAt *time.Time
	// SpaceCode is the code of the space the row holds, "" without one.
	SpaceCode string
}

// ReopenUser is the driver's own row as the reopen reads it, under FOR NO KEY UPDATE.
type ReopenUser struct {
	Status       string
	Deleted      bool
	BlockedUntil *time.Time
}

// NewArrivalException is the audit-trail row of one reopen.
type NewArrivalException struct {
	LotID, ReservationID, CreatedBy int64
	Reason                          string
	ReopenMinutes                   int
	PreviousStatus                  Status
	PreviousWindow, ReopenedWindow  Window
	PreviousExpiredAt               *time.Time
	PreviousBlockedUntil            *time.Time
	Now                             time.Time
}

// ReopenRepo is the part of the storage port behind the arrival exception.
// Like Repo, every method runs on the context transaction.
type ReopenRepo interface {
	// LockLotForBookingByID is LockLotForBooking by internal id (FOR SHARE).
	LockLotForBookingByID(ctx context.Context, lotID int64) (Lot, error)
	// LockForReopen locks the lot's reservation FOR UPDATE; ErrNotFound when
	// the lot has none.
	LockForReopen(ctx context.Context, lotID int64, id uuid.UUID) (ReopenRow, error)
	// UserForReopen reads the driver's row FOR NO KEY UPDATE, after the reservation
	// row: users are last in the lock order. ErrNotFound when there is none.
	UserForReopen(ctx context.Context, userID int64) (ReopenUser, error)
	// HasOtherActive reports a pending_payment or confirmed reservation of the
	// user other than reservationID.
	HasOtherActive(ctx context.Context, userID, reservationID int64) (bool, error)
	// Reopen returns an expired_no_show or confirmed reservation to confirmed
	// with window w, expired_at null, reopened_at now and no space. It maps a
	// 23505 on the one-active-per-driver index to ErrActiveExists.
	Reopen(ctx context.Context, id int64, w Window, now time.Time) error
	// ArrivalExceptionExists reports the reservation's exception row.
	ArrivalExceptionExists(ctx context.Context, reservationID int64) (bool, error)
	// InsertArrivalException stores the exception and returns its public id.
	InsertArrivalException(ctx context.Context, e NewArrivalException) (uuid.UUID, error)
	// LiftBlockIfSetAt clears the user's no-show block when it equals
	// expiredAt + blockDays, the block the expiry at expiredAt set; ok is
	// false when it was kept (none, or a later one).
	LiftBlockIfSetAt(ctx context.Context, userID int64, expiredAt time.Time, blockDays int) (ok bool, err error)
}
