package reservations

import (
	"context"
	"errors"
	"regexp"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/apperr"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/authz"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/errcodes"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/admin"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/audit"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/keyset"
)

// AdminDriver is the owner of a reservation as staff see it. A deleted
// account has none.
type AdminDriver struct {
	ID        uuid.UUID `json:"id"`
	Email     string    `json:"email"`
	FirstName string    `json:"first_name"`
	LastName  string    `json:"last_name"`
}

// AdminReservation is the admin list row (design 6.1).
type AdminReservation struct {
	ID           uuid.UUID    `json:"id"`
	Status       Status       `json:"status"`
	ArrivalAt    time.Time    `json:"arrival_at"`
	WindowStart  time.Time    `json:"window_start"`
	WindowEnd    time.Time    `json:"window_end"`
	FeeCents     int64        `json:"fee_cents"`
	CreatedAt    time.Time    `json:"created_at"`
	PlateDisplay string       `json:"plate_display"`
	Driver       *AdminDriver `json:"driver"`
	CancelledBy  *string      `json:"cancelled_by"`
	RefundReason *string      `json:"refund_reason"`
	CheckedInAt  *time.Time   `json:"checked_in_at"`
	StayID       *uuid.UUID   `json:"stay_id"`
}

// AdminPayment is a fee attempt of a reservation. FailedAt feeds the timeline
// only.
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
	FailedAt    *time.Time `json:"-"`
}

// AdminRefund is a refund of a reservation's fee. FailedAt feeds the timeline
// only.
type AdminRefund struct {
	ID          uuid.UUID  `json:"id"`
	Status      string     `json:"status"`
	AmountCents int64      `json:"amount_cents"`
	Reason      string     `json:"reason"`
	CreatedAt   time.Time  `json:"created_at"`
	SucceededAt *time.Time `json:"succeeded_at"`
	FailedAt    *time.Time `json:"-"`
}

// AdminReservationDetailRow is a reservation as the repo reads it for the
// detail: the list row, the lifecycle timestamps, its payments and refunds and
// the times of its stay. BuildTimeline reads nothing else.
type AdminReservationDetailRow struct {
	AdminReservation
	ConfirmedAt, CancelledAt, CompletedAt, ExpiredAt *time.Time
	StayEnteredAt, StayExitedAt                      *time.Time
	Payments                                         []AdminPayment
	Refunds                                          []AdminRefund
	Space                                            *SpaceRef
	Accessible                                       bool
	SpaceHistory                                     []SpaceHistoryEntry
	// ArrivalException is the reservation's arrival exception, nil without one.
	ArrivalException *ArrivalExceptionView
}

// SpaceHistoryEntry is one change of a reservation's assigned space, read from
// the guard's audit rows. At is the audit row's DB clock. From and To are space
// codes, nil for none; Reason is one of the contract's history reasons.
type SpaceHistoryEntry struct {
	At     time.Time `json:"at"`
	From   *string   `json:"from"`
	To     *string   `json:"to"`
	Reason string    `json:"reason"`
}

// AdminReservationDetail is the detail answer: the row, its assigned space and
// history, its payments and refunds, and the rebuilt timeline (oldest first).
type AdminReservationDetail struct {
	AdminReservation
	Payments     []AdminPayment      `json:"payments"`
	Refunds      []AdminRefund       `json:"refunds"`
	Timeline     []TimelineEvent     `json:"timeline"`
	Space        *spaceDTO           `json:"space"`
	Accessible   bool                `json:"accessible"`
	SpaceHistory []SpaceHistoryEntry `json:"space_history"`
	// ArrivalException and ReopenableUntil are D8: the exception, or nil, and
	// when an arrival exception can still be logged, or nil.
	ArrivalException *ArrivalExceptionView `json:"arrival_exception"`
	ReopenableUntil  *time.Time            `json:"reopenable_until"`
}

// AdminFilter selects one page of the admin list. From is the inclusive and To
// the exclusive bound of arrival_at, both UTC instants of lot-local midnights.
// Plate is already normalized. After is the keyset position.
type AdminFilter struct {
	Status   Status
	From, To *time.Time
	Plate    string
	Q        string
	After    *AdminCursor
	Limit    int
}

// AdminCursor is the keyset position after the last row of a page.
type AdminCursor struct {
	CreatedAt time.Time
	PublicID  uuid.UUID
}

// AdminQuery is what the repo runs. The service has already split Q into the
// public-id prefix and the email prefix, lower case. Limit includes the extra
// row that tells whether there is a next page.
type AdminQuery struct {
	Status                Status
	From, To              *time.Time
	Plate                 string
	IDPrefix, EmailPrefix string
	After                 *AdminCursor
	Limit                 int
}

// idPrefixShape is a typed public-id prefix: hex digits and dashes.
var idPrefixShape = regexp.MustCompile(`^[0-9a-fA-F-]{4,36}$`)

// searchQuery turns the typed q into the two prefixes the repo matches (F16):
// a hex-looking q matches the public id prefix or the email prefix, any other
// q the email prefix only. An empty q matches everything.
func searchQuery(q string) (idPrefix, emailPrefix string) {
	q = strings.ToLower(strings.TrimSpace(q))
	if q == "" {
		return "", ""
	}
	if idPrefixShape.MatchString(q) {
		return q, q
	}
	return "", q
}

// AdminList returns one page of the lot's reservations, newest first, and the
// cursor of the next page ("" on the last one). A call with a q or a plate is
// audited as admin.searched with a hash of the typed value, never the value
// (M4-34).
func (s *Service) AdminList(ctx context.Context, p authz.Principal, lotID int64, f AdminFilter) ([]AdminReservation, string, error) {
	if err := admin.Require(p); err != nil {
		return nil, "", err
	}
	if f.Limit < 1 || f.Limit > keyset.AdminMaxLimit {
		return nil, "", keyset.FieldError("limit", "numeric", "")
	}
	q := strings.TrimSpace(f.Q)
	id, email := searchQuery(q)
	query := AdminQuery{
		Status: f.Status, From: f.From, To: f.To, Plate: f.Plate,
		IDPrefix: id, EmailPrefix: email, After: f.After, Limit: f.Limit + 1,
	}
	var rows []AdminReservation
	read := func(ctx context.Context) (err error) {
		rows, err = s.repo.AdminList(ctx, lotID, query)
		return err
	}
	var err error
	if q == "" && f.Plate == "" {
		err = read(ctx)
	} else {
		err = s.tx.InTx(ctx, func(ctx context.Context) error {
			if err := admin.SetTxLimits(ctx); err != nil {
				return err
			}
			if err := read(ctx); err != nil {
				return err
			}
			return s.auditSearch(ctx, p, q, f.Plate)
		})
	}
	if err != nil {
		return nil, "", err
	}
	next := ""
	if len(rows) > f.Limit {
		rows = rows[:f.Limit]
		last := rows[f.Limit-1]
		next = keyset.Encode(last.CreatedAt, last.ID)
	}
	return rows, next, nil
}

// auditSearch writes the admin.searched row: no entity, and a hash of what was
// typed in place of it.
func (s *Service) auditSearch(ctx context.Context, p authz.Principal, q, plate string) error {
	var typed, names []string
	if q != "" {
		typed, names = append(typed, q), append(names, "q")
	}
	if plate != "" {
		typed, names = append(typed, plate), append(names, "plate")
	}
	uid := p.UserID
	return s.audit.Record(ctx, audit.Entry{
		Action: audit.AdminSearched, Actor: audit.ActorAdmin, ActorUserID: &uid, EntityType: "reservation",
		After: map[string]any{"query_hash": admin.QueryHash(strings.Join(typed, "|")), "filter": strings.Join(names, "+")},
	})
}

// AdminRecent returns the n newest reservations of the lot for the dashboard.
// It is not audited: no staff action reads a specific one.
func (s *Service) AdminRecent(ctx context.Context, lotID int64, n int) ([]AdminReservation, error) {
	return s.repo.AdminList(ctx, lotID, AdminQuery{Limit: n})
}

// AdminGet returns one reservation of the lot with its payments, refunds and
// timeline, and audits the read as reservation.viewed. An unknown id, a
// malformed one and another lot's are the same 404.
func (s *Service) AdminGet(ctx context.Context, p authz.Principal, lotID int64, id uuid.UUID) (AdminReservationDetail, error) {
	if err := admin.Require(p); err != nil {
		return AdminReservationDetail{}, err
	}
	var out AdminReservationDetail
	err := s.tx.InTx(ctx, func(ctx context.Context) error {
		if err := admin.SetTxLimits(ctx); err != nil {
			return err
		}
		var err error
		if out, err = s.adminDetail(ctx, lotID, id); err != nil {
			return err
		}
		uid := p.UserID
		return s.audit.Record(ctx, audit.Entry{
			Action: audit.ReservationViewed, Actor: audit.ActorAdmin, ActorUserID: &uid,
			EntityType: "reservation", EntityID: id.String(),
		})
	})
	return out, err
}

// adminDetail loads the detail without auditing it. The admin mutations that
// answer with the detail reuse it, so they write one audit row, not two (F13).
func (s *Service) adminDetail(ctx context.Context, lotID int64, id uuid.UUID) (AdminReservationDetail, error) {
	row, err := s.repo.AdminDetail(ctx, lotID, id)
	if errors.Is(err, ErrNotFound) {
		return AdminReservationDetail{}, apperr.NotFound(errcodes.ReservationNotFound)
	}
	if err != nil {
		return AdminReservationDetail{}, err
	}
	return AdminReservationDetail{
		AdminReservation: row.AdminReservation, Payments: row.Payments, Refunds: row.Refunds,
		Timeline: BuildTimeline(row), Accessible: row.Accessible,
		Space: toSpaceDTO(row.Space), SpaceHistory: row.SpaceHistory,
		ArrivalException: row.ArrivalException,
		ReopenableUntil:  reopenableUntil(row, row.ArrivalException != nil, s.clock.Now()),
	}, nil
}
