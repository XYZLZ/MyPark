package gate

import (
	"context"
	"errors"
	"time"

	"github.com/google/uuid"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/apperr"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/authz"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/errcodes"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/admin"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/audit"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/notifications"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/clock"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/keyset"
)

// AdminStay is the admin list row of a stay (design 6.1). It never carries a
// ticket code or its hash.
type AdminStay struct {
	ID             uuid.UUID  `json:"id"`
	Status         Status     `json:"status"`
	CredentialKind string     `json:"credential_kind"`
	AcceptedAt     time.Time  `json:"accepted_at"`
	EnteredAt      *time.Time `json:"entered_at"`
	PaidAt         *time.Time `json:"paid_at"`
	ExitDeadlineAt *time.Time `json:"exit_deadline_at"`
	ExitedAt       *time.Time `json:"exited_at"`
	VoidedAt       *time.Time `json:"voided_at"`
	LostTicket     bool       `json:"lost_ticket"`
	ClosedByAdmin  bool       `json:"closed_by_admin"`
	ReservationID  *uuid.UUID `json:"reservation_id"`
	PlateDisplay   *string    `json:"plate_display"`
	EmployeeCardID *uuid.UUID `json:"employee_card_id"`
}

// AdminPayment is a parking fee of a stay, in the shape of the reservation
// detail's payments.
type AdminPayment struct {
	ID          uuid.UUID  `json:"id"`
	ReceiptNo   *string    `json:"receipt_no"`
	Kind        string     `json:"kind"`
	Method      string     `json:"method"`
	AmountCents int64      `json:"amount_cents"`
	Status      string     `json:"status"`
	CardBrand   *string    `json:"card_brand"`
	CardLast4   *string    `json:"card_last4"`
	FailureCode *string    `json:"failure_code"`
	CreatedAt   time.Time  `json:"created_at"`
	SucceededAt *time.Time `json:"succeeded_at"`
}

// AdminStayRow is a stay as the read repo returns it for the detail: the row,
// the stay the fee calculator prices, the card's employee code and payments.
type AdminStayRow struct {
	AdminStay
	Stay         Stay
	EmployeeCode *string
	Payments     []AdminPayment
}

// AdminStayDetail is the detail answer. AmountDueCents is set only for a stay
// that is inside (active or paid).
type AdminStayDetail struct {
	AdminStay
	AmountDueCents *int64         `json:"amount_due_cents"`
	Payments       []AdminPayment `json:"payments"`
	EmployeeCode   *string        `json:"employee_code"`
}

// LostTicketResult is the admin lost ticket answer. TicketCode is the new
// code, returned this once and never stored or logged (P5).
type LostTicketResult struct {
	Stay       AdminStayDetail `json:"stay"`
	TicketCode string          `json:"ticket_code"`
}

// Cursor is the keyset position after the last row of a stays page.
type Cursor struct {
	AcceptedAt time.Time
	PublicID   uuid.UUID
}

// StayFilter selects one page of the admin list. From and To bound
// accepted_at, both inclusive. Credential is a stays credential_kind.
type StayFilter struct {
	Status     Status
	Credential string
	From, To   *time.Time
	// CardID limits the list to one employee card (its internal id); 0 is no filter.
	CardID int64
	After  *Cursor
	Limit  int
}

// Admin is the stay use cases for staff (design 10 rule 2): reads, force-close,
// lost ticket and the desk admit. It shares the Service's repo, fee calculator and
// reservation port, so an admin action prices and moves a stay exactly as
// the devices do.
type Admin struct {
	svc    *Service
	tx     database.TxRunnerPort
	read   AdminReadRepo
	audit  audit.Recorder
	notify notifications.Notifier
	clk    clock.Clock
}

// NewAdmin returns an Admin (F14).
func NewAdmin(svc *Service, tx database.TxRunnerPort, read AdminReadRepo, rec audit.Recorder, notify notifications.Notifier, clk clock.Clock) *Admin {
	return &Admin{svc: svc, tx: tx, read: read, audit: rec, notify: notify, clk: clk}
}

// List returns one page of the lot's stays, newest accepted first, and the
// cursor of the next page ("" on the last one). It is not audited.
func (a *Admin) List(ctx context.Context, p authz.Principal, lotID int64, f StayFilter) ([]AdminStay, string, error) {
	if err := admin.Require(p); err != nil {
		return nil, "", err
	}
	if f.Limit < 1 || f.Limit > keyset.AdminMaxLimit {
		return nil, "", keyset.FieldError("limit", "numeric", "")
	}
	limit := f.Limit
	f.Limit++ // the extra row tells whether there is a next page
	rows, err := a.read.ListStays(ctx, lotID, f)
	if err != nil {
		return nil, "", err
	}
	next := ""
	if len(rows) > limit {
		rows = rows[:limit]
		last := rows[limit-1]
		next = keyset.Encode(last.AcceptedAt, last.ID)
	}
	return rows, next, nil
}

// Get returns one stay of the lot with its payments and what it owes now, and
// audits the read as stay.viewed (M4-34). An unknown id, a malformed one and
// another lot's are the same 404.
func (a *Admin) Get(ctx context.Context, p authz.Principal, lotID int64, id uuid.UUID) (AdminStayDetail, error) {
	if err := admin.Require(p); err != nil {
		return AdminStayDetail{}, err
	}
	var out AdminStayDetail
	err := a.tx.InTx(ctx, func(ctx context.Context) error {
		if err := admin.SetTxLimits(ctx); err != nil {
			return err
		}
		var err error
		if out, err = a.detail(ctx, lotID, id, a.clk.Now()); err != nil {
			return err
		}
		return a.record(ctx, p, audit.StayViewed, id, "", nil, nil)
	})
	return out, err
}

// ForceClose closes an active or paid stay as staff (M4-13, P4). It takes the
// exit pass's locks in the same order, lot_occupancy then the stay, then the
// reservation through Complete (F19). Nothing is paid: what the stay owed is
// audited as uncollected_cents.
func (a *Admin) ForceClose(ctx context.Context, p authz.Principal, lotID int64, id uuid.UUID, rawReason string) (AdminStayDetail, error) {
	if err := admin.Require(p); err != nil {
		return AdminStayDetail{}, err
	}
	reason, err := admin.ParseReason(rawReason)
	if err != nil {
		return AdminStayDetail{}, err
	}
	var out AdminStayDetail
	err = a.tx.InTx(ctx, func(ctx context.Context) error {
		if err := admin.SetTxLimits(ctx); err != nil {
			return err
		}
		if _, err := a.svc.repo.LockLotOccupancy(ctx, lotID); err != nil {
			return err
		}
		stay, err := a.lockStay(ctx, lotID, id)
		if err != nil {
			return err
		}
		if !CanForceClose(stay.Status) {
			return notClosable(stay.Status)
		}
		now := a.clk.Now()
		// A paid stay inside its window owes 0; a lapsed one owes its overstay.
		due, _, _, err := a.svc.amountDue(ctx, stay, now)
		if err != nil {
			return err
		}
		if err := a.svc.repo.ForceCloseStay(ctx, lotID, stay.ID, now); err != nil {
			return err
		}
		if stay.ReservationID != 0 {
			if err := a.svc.reservations.Complete(ctx, stay.ReservationID, now); err != nil {
				return err
			}
		}
		version, err := a.svc.repo.BumpOccupancy(ctx, lotID, -1, now)
		if err != nil {
			return err
		}
		if err := a.svc.repo.NotifyLotChanged(ctx, lotID, version); err != nil {
			return err
		}
		if err := a.record(ctx, p, audit.StayForceClosed, id, reason,
			map[string]any{"status": string(stay.Status)},
			map[string]any{"status": string(StatusExited), "uncollected_cents": due}); err != nil {
			return err
		}
		out, err = a.detail(ctx, lotID, id, now)
		return err
	})
	return out, err
}

// MarkLost marks an inside ticket stay lost as staff (M4-14, P5), exactly as
// the pay station's lost ticket: it locks only the stay, reopens a lapsed
// window, rotates the code and prices the lost fee. The audit row holds the
// amount due, never the code.
func (a *Admin) MarkLost(ctx context.Context, p authz.Principal, lotID int64, id uuid.UUID, rawReason string) (LostTicketResult, error) {
	if err := admin.Require(p); err != nil {
		return LostTicketResult{}, err
	}
	reason, err := admin.ParseReason(rawReason)
	if err != nil {
		return LostTicketResult{}, err
	}
	var out LostTicketResult
	err = a.tx.InTx(ctx, func(ctx context.Context) error {
		if err := admin.SetTxLimits(ctx); err != nil {
			return err
		}
		stay, err := a.lockStay(ctx, lotID, id)
		if err != nil {
			return err
		}
		if stay.CredentialKind != KindTicket {
			return apperr.Conflict(errcodes.StayNotTicket)
		}
		if !inside(stay.Status) {
			return notClosable(stay.Status)
		}
		now := a.clk.Now()
		if err := a.svc.reactivateIfLapsed(ctx, &stay, now); err != nil {
			return err
		}
		code, due, _, err := a.svc.markLost(ctx, lotID, stay, now)
		if err != nil {
			return err
		}
		if err := a.record(ctx, p, audit.StayLostTicketMarked, id, reason, nil,
			map[string]any{"amount_due_cents": due}); err != nil {
			return err
		}
		detail, err := a.detail(ctx, lotID, id, now)
		out = LostTicketResult{Stay: detail, TicketCode: code}
		return err
	})
	return out, err
}

// lockStay locks the lot's stay, answering 404 stay.not_found for none.
func (a *Admin) lockStay(ctx context.Context, lotID int64, id uuid.UUID) (Stay, error) {
	stay, err := a.svc.repo.StayForUpdate(ctx, lotID, id)
	if errors.Is(err, ErrNotFound) {
		return Stay{}, apperr.NotFound(errcodes.StayNotFound)
	}
	return stay, err
}

func notClosable(st Status) error {
	return apperr.Conflict(errcodes.StayNotClosable).WithDetails(map[string]any{"status": string(st)})
}

// detail loads the detail without auditing it, so a mutation that answers
// with it writes one audit row, not two (F13). It runs in a transaction:
// pricing reads the stay's payments through the gate repo.
func (a *Admin) detail(ctx context.Context, lotID int64, id uuid.UUID, now time.Time) (AdminStayDetail, error) {
	row, err := a.read.StayDetail(ctx, lotID, id)
	if errors.Is(err, ErrNotFound) {
		return AdminStayDetail{}, apperr.NotFound(errcodes.StayNotFound)
	}
	if err != nil {
		return AdminStayDetail{}, err
	}
	out := AdminStayDetail{AdminStay: row.AdminStay, Payments: row.Payments, EmployeeCode: row.EmployeeCode}
	if inside(row.Stay.Status) {
		// A lapsed paid stay prices as its overstay without being written.
		due, _, _, err := a.svc.amountDue(ctx, row.Stay, now)
		if err != nil {
			return AdminStayDetail{}, err
		}
		out.AmountDueCents = &due
	}
	return out, nil
}

// record writes the admin audit row of an action on the stay.
func (a *Admin) record(ctx context.Context, p authz.Principal, action string, id uuid.UUID, reason string, before, after map[string]any) error {
	uid := p.UserID
	return a.audit.Record(ctx, audit.Entry{
		Action: action, Actor: audit.ActorAdmin, ActorUserID: &uid, EntityType: "stay", EntityID: id.String(),
		Before: before, After: after, Reason: reason,
	})
}
