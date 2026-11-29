package reservations

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"time"

	"github.com/google/uuid"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/apperr"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/errcodes"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/alerts"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/audit"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/notifications"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/payments"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/tariffs"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/clock"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database"
)

// Deps are the Service's dependencies.
type Deps struct {
	Tx      database.TxRunnerPort
	Repo    Repo
	Tariffs tariffs.Current
	Avail   Availability
	Clock   clock.Clock
	Log     *slog.Logger

	// The payment side. They stay nil in tests that never pay or apply.
	Fees          payments.Fees
	Gateway       payments.Gateway
	Notify        notifications.Notifier
	Alerts        alerts.Recorder // nil in tests that never meet a duplicate charge
	Audit         audit.Recorder  // nil in tests that never serve the admin reads
	QRKey         []byte          // signs QR tokens (QR_HMAC_KEY)
	ChargeTimeout time.Duration   // PAYMENT_CHARGE_TIMEOUT
	Rand          io.Reader       // QR nonces; nil means crypto/rand
}

// Service holds the reservation use cases.
type Service struct {
	tx      database.TxRunnerPort
	repo    Repo
	tariffs tariffs.Current
	avail   Availability
	clock   clock.Clock
	log     *slog.Logger

	fees          payments.Fees
	gateway       payments.Gateway
	notify        notifications.Notifier
	alerts        alerts.Recorder
	audit         audit.Recorder
	qrKey         []byte
	chargeTimeout time.Duration
	rand          io.Reader
}

// NewService returns a Service.
func NewService(d Deps) *Service {
	if d.Rand == nil {
		d.Rand = rand.Reader
	}
	return &Service{
		tx: d.Tx, repo: d.Repo, tariffs: d.Tariffs, avail: d.Avail, clock: d.Clock, log: d.Log,
		fees: d.Fees, gateway: d.Gateway, notify: d.Notify, alerts: d.Alerts, audit: d.Audit, qrKey: d.QRKey, chargeTimeout: d.ChargeTimeout, rand: d.Rand,
	}
}

var _ payments.OutcomeApplier = (*Service)(nil)

// QuoteInput is a quote request.
type QuoteInput struct {
	LotID     uuid.UUID
	ArrivalAt time.Time
	VehicleID *uuid.UUID
}

// QuoteResult is the quote of a reservation (design 7.2).
type QuoteResult struct {
	LotID             uuid.UUID
	ArrivalAt         time.Time
	Window            Window
	FeeCents          int64
	PaymentTimeoutMin int
}

// CreateInput is a create request.
type CreateInput struct {
	LotID, VehicleID uuid.UUID
	ArrivalAt        time.Time
	// Accessible asks for an accessible space (absent in the request means false).
	Accessible bool
}

// View is the reservation representation of design 7.1 without the payment,
// refund and stay parts, which arrive with the payment slices (the API shows
// them as null until then).
type View struct {
	ID           uuid.UUID
	LotID        uuid.UUID
	Vehicle      VehicleRef
	ArrivalAt    time.Time
	Window       Window
	Status       Status
	FeeCents     int64
	PaymentDueAt time.Time
	CreatedAt    time.Time

	// Accessible is the driver's accessible request; Space is the assigned
	// space, nil until one is assigned.
	Accessible bool
	Space      *SpaceRef

	ConfirmedAt  *time.Time
	CancelledAt  *time.Time
	CancelledBy  *string
	RefundReason *string
	CheckedInAt  *time.Time
	CompletedAt  *time.Time
	ExpiredAt    *time.Time

	// LatestPayment is the newest fee attempt, nil before the first one. It is
	// filled by the read paths (Get, List, the pay answer), not by the repo.
	LatestPayment *PaymentRef
	// Refund is the newest refund of that payment, nil when none was queued.
	Refund *RefundRef
}

// NameRef is a level or block as the API shows it.
type NameRef struct{ Code, Name string }

// SpaceRef is the space a reservation holds (design D15).
type SpaceRef struct {
	Code, Kind   string
	Level, Block NameRef
}

// checked is the outcome of the checks the quote and the create share.
type checked struct {
	lot     Lot
	vehicle VehicleRef
	arrival time.Time
	window  Window
	policy  Policy
	fee     int64
	tariff  int64
}

// capacity is the reservable cap of the lot (design 8.3).
func (c checked) capacity() int {
	return Cap(c.policy.MaxReservablePct, c.lot.Capacity-c.lot.OutOfService)
}

// lotLoader reads the lot of a quote or create: the quote's unlocked read, or
// the create's FOR SHARE lock (preflight F9).
type lotLoader func(ctx context.Context, lotPublicID uuid.UUID) (Lot, error)

// userLocker re-checks the caller's own account under a lock: the create's
// lockBookingUser, or the quote's noUserLock.
type userLocker func(ctx context.Context, userID int64) error

// noUserLock is the quote's userLocker: it writes nothing, so it takes no lock.
func noUserLock(context.Context, int64) error { return nil }

// lockBookingUser takes the driver's own row FOR SHARE (C14). A suspension
// or deletion that committed after the request was authenticated is refused
// here, as the authenticator would have: suspended is 403
// auth.account_suspended, anything else that is not active is 401.
func (s *Service) lockBookingUser(ctx context.Context, userID int64) error {
	u, err := s.repo.LockUserForBooking(ctx, userID)
	switch {
	case errors.Is(err, ErrNotFound):
		return apperr.Unauthenticated(errcodes.AuthUnauthenticated)
	case err != nil:
		return err
	case u.Deleted || u.Status == userStatusDeleted:
		return apperr.Unauthenticated(errcodes.AuthUnauthenticated)
	case u.Status == userStatusSuspended:
		return apperr.Forbidden(errcodes.AuthAccountSuspended)
	case u.Status != userStatusActive:
		return apperr.Unauthenticated(errcodes.AuthUnauthenticated)
	}
	return nil
}

// The users.status values the booking lock reads.
const (
	userStatusActive    = "active"
	userStatusSuspended = "suspended"
	userStatusDeleted   = "deleted"
)

// check runs design 7.3 checks 1 to 8 in order. A nil vehicle skips check 2
// (a quote without vehicle_id). The policy is read before check 5 because the
// booking horizon comes from it; its own failures surface at check 6. A live
// closure overlapping the hold window refuses right after the window is
// known (M4-38): the lot-closed check covers a closure in force now.
//
// lockUser runs right after the lot lock and before the vehicle share lock
// (C15): account deletion locks users then vehicles, so the reverse order
// would deadlock a create against a delete of the same driver.
func (s *Service) check(ctx context.Context, loadLot lotLoader, lockUser userLocker, userID int64, lotID uuid.UUID, vehicleID *uuid.UUID, rawArrival, now time.Time) (checked, error) {
	var c checked
	lot, err := loadLot(ctx, lotID)
	if errors.Is(err, ErrNotFound) {
		return c, apperr.NotFound(errcodes.LotNotFound)
	}
	if err != nil {
		return c, err
	}
	c.lot = lot
	if err := lockUser(ctx, userID); err != nil {
		return c, err
	}

	if vehicleID != nil {
		v, err := s.repo.VehicleForShare(ctx, userID, *vehicleID)
		if errors.Is(err, ErrNotFound) {
			return c, apperr.NotFound(errcodes.VehicleNotFound)
		}
		if err != nil {
			return c, err
		}
		c.vehicle = v
	}

	until, err := s.repo.BlockedUntil(ctx, userID)
	if err != nil {
		return c, err
	}
	if until.After(now) {
		return c, apperr.Conflict(errcodes.ReservationBlockedNoShows).
			WithDetails(map[string]any{"blocked_until": until.UTC()})
	}
	if lot.Closed {
		return c, apperr.Conflict(errcodes.ReservationLotClosed)
	}

	policy, err := s.repo.PolicyAt(ctx, lot.ID, now)
	if err != nil {
		return c, fmt.Errorf("reservations: policy of lot %d: %w", lot.ID, err)
	}
	c.policy = policy
	arrival, code := NormalizeArrival(rawArrival, now, policy.BookingHorizonDays)
	switch code {
	case errcodes.ReservationArrivalInPast, errcodes.ReservationBeyondHorizon:
		return c, apperr.Invalid(code)
	}
	c.arrival = arrival
	c.window = HoldWindow(arrival, policy)
	closed, err := s.repo.ClosureOverlaps(ctx, lot.ID, c.window)
	if err != nil {
		return c, err
	}
	if closed {
		return c, apperr.Conflict(errcodes.ReservationFacilityClosed)
	}

	if err := CheckPhase1(policy); err != nil {
		s.log.ErrorContext(ctx, "reservations: policy unsupported", "lot_id", lot.ID, "err", err)
		return c, err
	}
	tv, err := s.tariffs.AtTime(ctx, lot.ID, now)
	if err != nil {
		return c, fmt.Errorf("reservations: tariff of lot %d: %w", lot.ID, err)
	}
	if fields := tariffs.CheckTariff(tv.Tariff); len(fields) > 0 {
		err := fmt.Errorf("reservations: tariff version %d is unusable: %v (M3B-49)", tv.ID, fields)
		s.log.ErrorContext(ctx, "reservations: tariff unusable", "lot_id", lot.ID, "err", err)
		return c, err
	}
	c.fee, c.tariff = tv.Tariff.ReservationFee, tv.ID

	active, err := s.repo.HasActive(ctx, userID)
	if err != nil {
		return c, err
	}
	if active {
		return c, apperr.Conflict(errcodes.ReservationActiveExists)
	}

	if !c.window.Start.After(now) {
		snap, err := s.avail.Snapshot(ctx, lot.ID)
		if err != nil {
			return c, err
		}
		if snap.Available < 1 {
			return c, apperr.Conflict(errcodes.ReservationNoSpaceNow)
		}
	}
	return c, nil
}

// Quote runs the create checks and prices the reservation. It writes nothing,
// but runs in a transaction with the same timeouts as create (M3B-55) so the
// vehicle share lock cannot wait without limit. Its capacity answer comes
// from an unlocked slot read (M3B-57).
func (s *Service) Quote(ctx context.Context, userID int64, in QuoteInput) (QuoteResult, error) {
	var out QuoteResult
	err := s.tx.InTx(ctx, func(ctx context.Context) error {
		if err := s.repo.SetTxLimits(ctx); err != nil {
			return err
		}
		c, err := s.check(ctx, s.repo.LotForReservation, noUserLock, userID, in.LotID, in.VehicleID, in.ArrivalAt, s.clock.Now())
		if err != nil {
			return err
		}
		held, err := s.repo.SlotLoads(ctx, c.lot.ID, c.window)
		if err != nil {
			return err
		}
		if CapReached(held, c.capacity()) {
			return apperr.Conflict(errcodes.ReservationCapacityReached)
		}
		out = QuoteResult{
			LotID: c.lot.PublicID, ArrivalAt: c.arrival, Window: c.window,
			FeeCents: c.fee, PaymentTimeoutMin: c.policy.PaymentTimeoutMin,
		}
		return nil
	})
	return out, err
}

// PaymentRef is the newest fee attempt of a reservation as clients see it.
type PaymentRef struct {
	ID          uuid.UUID
	Status      string
	FailureCode string // set when failed
}

// RefundRef is a refund as clients see it.
type RefundRef struct {
	ID          uuid.UUID
	Status      string
	AmountCents int64
	Reason      string
	SucceededAt *time.Time
}

// withLatestPayment fills v.LatestPayment inside the transaction of ctx. A
// service built without a payments port leaves it nil.
func (s *Service) withLatestPayment(ctx context.Context, reservationRowID int64, v *View) error {
	if s.fees == nil {
		return nil
	}
	fee, found, err := s.fees.LatestFee(ctx, reservationRowID)
	if err != nil || !found {
		return err
	}
	v.LatestPayment = &PaymentRef{ID: fee.PublicID, Status: fee.Status, FailureCode: fee.FailureCode}
	// Only a charge that went through can have been refunded.
	if fee.Status != payments.StatusSucceeded && fee.Status != payments.StatusRefunded {
		return nil
	}
	rf, found, err := s.fees.LatestRefund(ctx, fee.ID)
	if err != nil || !found {
		return err
	}
	v.Refund = &RefundRef{ID: rf.PublicID, Status: rf.Status, AmountCents: rf.AmountCents, Reason: rf.Reason, SucceededAt: rf.SucceededAt}
	return nil
}
