package monitoring

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/apperr"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/authz"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/errcodes"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/alerts"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/payments"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database/dbgen"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/keyset"
)

// ResolvedBy is the admin who resolved an alert (contract AlertSummary).
type ResolvedBy struct {
	ID    uuid.UUID `json:"id"`
	Email string    `json:"email"`
}

// AlertSummary is one row of the alert list (contract AlertSummary).
type AlertSummary struct {
	ID            uuid.UUID   `json:"id"`
	Kind          alerts.Kind `json:"kind"`
	Reason        *string     `json:"reason"`
	State         string      `json:"state"`
	OpenedAt      time.Time   `json:"opened_at"`
	ResolvedAt    *time.Time  `json:"resolved_at"`
	ReservationID *uuid.UUID  `json:"reservation_id"`
	StayID        *uuid.UUID  `json:"stay_id"`
	PaymentID     *uuid.UUID  `json:"payment_id"`
	ResolvedBy    *ResolvedBy `json:"resolved_by"`
	Automatic     bool        `json:"automatic"`
}

// RefundEligibility says whether an admin refund of a payment is possible now
// (contract RefundEligibility). Reason is nil exactly when Eligible.
type RefundEligibility struct {
	PaymentID   uuid.UUID                     `json:"payment_id"`
	AmountCents int64                         `json:"amount_cents"`
	Eligible    bool                          `json:"eligible"`
	Reason      *payments.NotRefundableReason `json:"reason"`
}

// AlertDetail is an alert with its details, resolution note and refund state
// (contract AlertDetail).
type AlertDetail struct {
	AlertSummary
	Details        map[string]string  `json:"details"`
	ResolutionNote *string            `json:"resolution_note"`
	Refund         *RefundEligibility `json:"refund"`
}

// alertRow is the shared shape of the list and detail rows.
type alertRow struct {
	publicID        uuid.UUID
	kind            string
	details         []byte
	openedAt        pgtype.Timestamptz
	resolvedAt      pgtype.Timestamptz
	resolvedByID    pgtype.UUID
	resolvedByEmail string
}

// summary builds the list row. A details value that is not a valid UUID under
// reservation_id, stay_id or payment_id lifts to null: old rows carry text.
func (r alertRow) summary() (AlertSummary, map[string]string, error) {
	details, err := parseDetails(r.details)
	if err != nil {
		return AlertSummary{}, nil, fmt.Errorf("monitoring: alert %s details: %w", r.publicID, err)
	}
	s := AlertSummary{
		ID: r.publicID, Kind: alerts.Kind(r.kind), State: string(StateOpen), OpenedAt: r.openedAt.Time,
		ReservationID: liftID(details["reservation_id"]),
		StayID:        liftID(details["stay_id"]),
		PaymentID:     liftID(details["payment_id"]),
	}
	if reason, ok := details["reason"]; ok {
		s.Reason = &reason
	}
	if r.resolvedAt.Valid {
		at := r.resolvedAt.Time
		s.State, s.ResolvedAt = string(StateResolved), &at
		s.Automatic = !r.resolvedByID.Valid
	}
	if r.resolvedByID.Valid {
		s.ResolvedBy = &ResolvedBy{ID: r.resolvedByID.Bytes, Email: r.resolvedByEmail}
	}
	return s, details, nil
}

// parseDetails reads the stored details object as a string map. A non-string
// value (never written today) is kept as its JSON text.
func parseDetails(raw []byte) (map[string]string, error) {
	var generic map[string]any
	if err := json.Unmarshal(raw, &generic); err != nil {
		return nil, err
	}
	out := make(map[string]string, len(generic))
	for k, v := range generic {
		if s, ok := v.(string); ok {
			out[k] = s
			continue
		}
		b, err := json.Marshal(v)
		if err != nil {
			return nil, err
		}
		out[k] = string(b)
	}
	return out, nil
}

func liftID(s string) *uuid.UUID {
	id, err := uuid.Parse(s)
	if err != nil || len(s) != 36 {
		return nil
	}
	return &id
}

func notFound() error { return apperr.NotFound(errcodes.AlertNotFound) }

// ListAlerts returns one page of the lot's alerts for the filter's state and
// the next cursor ("" at the end). Open alerts come newest opened first and
// resolved ones newest resolved first (N2).
func (s *Service) ListAlerts(ctx context.Context, p authz.Principal, lotID int64, f AlertFilter) ([]AlertSummary, string, error) {
	if f.Limit < 1 {
		return nil, "", keyset.FieldError("limit", "min", "1")
	}
	if f.Limit > keyset.AdminMaxLimit {
		return nil, "", keyset.FieldError("limit", "max", fmt.Sprint(keyset.AdminMaxLimit))
	}
	var kind pgtype.Text
	if f.Kind != "" {
		kind = pgtype.Text{String: f.Kind, Valid: true}
	}
	var afterAt pgtype.Timestamptz
	var afterID pgtype.UUID
	if f.Cursor != "" {
		at, id, err := keyset.DecodeField(f.Cursor)
		if err != nil {
			return nil, "", err
		}
		afterAt = pgtype.Timestamptz{Time: at, Valid: true}
		afterID = pgtype.UUID{Bytes: id, Valid: true}
	}
	pageSize := int32(f.Limit + 1)

	var rows []alertRow
	err := s.read(ctx, p, func(ctx context.Context, q *dbgen.Queries) error {
		if f.State == StateResolved {
			res, err := q.ListResolvedAlerts(ctx, dbgen.ListResolvedAlertsParams{
				LotID: lotID, Kind: kind, AfterAt: afterAt, AfterID: afterID, PageSize: pageSize})
			for _, r := range res {
				rows = append(rows, alertRow{r.PublicID, r.Kind, r.Details, r.OpenedAt, r.ResolvedAt, r.ResolvedByPublicID, r.ResolvedByEmail})
			}
			return wrap(err, "list resolved alerts")
		}
		res, err := q.ListOpenAlerts(ctx, dbgen.ListOpenAlertsParams{
			LotID: lotID, Kind: kind, AfterAt: afterAt, AfterID: afterID, PageSize: pageSize})
		for _, r := range res {
			rows = append(rows, alertRow{r.PublicID, r.Kind, r.Details, r.OpenedAt, r.ResolvedAt, r.ResolvedByPublicID, r.ResolvedByEmail})
		}
		return wrap(err, "list open alerts")
	})
	if err != nil {
		return nil, "", err
	}

	next := ""
	if len(rows) > f.Limit {
		rows = rows[:f.Limit]
		last := rows[f.Limit-1]
		cursorAt := last.openedAt.Time
		if f.State == StateResolved {
			cursorAt = last.resolvedAt.Time
		}
		next = keyset.Encode(cursorAt, last.publicID)
	}
	out := make([]AlertSummary, len(rows))
	for i, r := range rows {
		if out[i], _, err = r.summary(); err != nil {
			return nil, "", err
		}
	}
	return out, next, nil
}

// GetAlert returns one alert of the lot. A malformed, unknown or foreign id
// is the same 404 alert.not_found (N3). The refund block is set only when the
// alert names a payment of the lot.
func (s *Service) GetAlert(ctx context.Context, p authz.Principal, lotID int64, id uuid.UUID) (AlertDetail, error) {
	var out AlertDetail
	err := s.read(ctx, p, func(ctx context.Context, q *dbgen.Queries) error {
		row, err := q.GetAlert(ctx, dbgen.GetAlertParams{LotID: lotID, PublicID: id})
		if errors.Is(err, pgx.ErrNoRows) {
			return notFound()
		}
		if err != nil {
			return wrap(err, "get alert")
		}
		out, err = alertRow{row.PublicID, row.Kind, row.Details, row.OpenedAt, row.ResolvedAt,
			row.ResolvedByPublicID, row.ResolvedByEmail}.detail(ctx, q, lotID, row.ResolutionNote)
		return err
	})
	return out, err
}

// detail builds the alert detail: the summary, the details, the note and, when
// the alert names a payment of the lot, the refund eligibility.
func (r alertRow) detail(ctx context.Context, q *dbgen.Queries, lotID int64, note pgtype.Text) (AlertDetail, error) {
	sum, details, err := r.summary()
	if err != nil {
		return AlertDetail{}, err
	}
	out := AlertDetail{AlertSummary: sum, Details: details}
	if note.Valid {
		n := note.String
		out.ResolutionNote = &n
	}
	if sum.PaymentID != nil {
		if out.Refund, err = eligibilityFor(ctx, q, lotID, *sum.PaymentID); err != nil {
			return AlertDetail{}, err
		}
	}
	return out, nil
}

// eligibilityFor computes the refund eligibility of a payment of the lot from
// its current state (N3, N6). It is nil when the payment does not exist in the
// lot. It only reads, for the alert detail; the admin refund (refund.go) applies
// the same rule to the state it read under its locks (preflight F6).
func eligibilityFor(ctx context.Context, q *dbgen.Queries, lotID int64, paymentPublicID uuid.UUID) (*RefundEligibility, error) {
	pay, err := q.GetPaymentForRefund(ctx, dbgen.GetPaymentForRefundParams{PublicID: paymentPublicID, LotID: lotID})
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, wrap(err, "get payment for refund")
	}
	live, err := q.GetLiveRefundStatus(ctx, pay.ID)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return nil, wrap(err, "get live refund status")
	}
	open, err := q.ListOpenRefundAlertsForPayment(ctx, dbgen.ListOpenRefundAlertsForPaymentParams{
		LotID: lotID, PaymentPublicID: paymentPublicID.String()})
	if err != nil {
		return nil, wrap(err, "list open refund alerts")
	}
	reasons := make([]string, len(open))
	for i, a := range open {
		reasons[i] = a.Reason
	}
	e := payments.RefundEligibility(payments.EligibilityInput{
		Kind: pay.Kind, Status: pay.Status, IdempotencyKey: pay.IdempotencyKey, ProviderRef: pay.ProviderRef,
		LiveRefund: live, OpenAlertReasons: reasons,
	})
	out := &RefundEligibility{PaymentID: pay.PublicID, AmountCents: pay.AmountCents, Eligible: e.Eligible}
	if !e.Eligible {
		reason := e.Reason
		out.Reason = &reason
	}
	return out, nil
}

func wrap(err error, what string) error {
	if err == nil {
		return nil
	}
	return fmt.Errorf("monitoring: %s: %w", what, err)
}
