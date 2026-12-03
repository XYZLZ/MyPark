package analytics

import (
	"context"
	"fmt"
	"math"
	"time"

	"github.com/XYZLZ/MyPark/apps/server/internal/features/admin"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database/dbgen"
)

// ReservationCounters are the cohort counters of one day or of the range.
type ReservationCounters struct {
	Created                int64 `json:"created"`
	Confirmed              int64 `json:"confirmed"`
	CancelledWithRefund    int64 `json:"cancelled_with_refund"`
	CancelledWithoutRefund int64 `json:"cancelled_without_refund"`
	Completed              int64 `json:"completed"`
	ExpiredNoShow          int64 `json:"expired_no_show"`
	FeeRevenueCents        int64 `json:"fee_revenue_cents"`
}

// ReservationDay is the cohort created on one local day.
type ReservationDay struct {
	Date string `json:"date"`
	ReservationCounters
}

// ReservationTotals are the day sums plus the no-show rate.
type ReservationTotals struct {
	ReservationCounters
	// NoShowRate is 0..1, nil when nothing completed or expired as a no-show.
	NoShowRate *float64 `json:"no_show_rate"`
}

// ReservationMetrics is the reservation cohort of a range (A7, M4-24). Every
// day of the range appears, with zeros when it has no reservation.
type ReservationMetrics struct {
	From   string            `json:"from"`
	To     string            `json:"to"`
	Totals ReservationTotals `json:"totals"`
	Days   []ReservationDay  `json:"days"`
}

// RevenueLine is one of the three fixed revenue lines (A9).
type RevenueLine struct {
	Kind           string  `json:"kind"`
	CredentialKind *string `json:"credential_kind"`
	Payments       int64   `json:"payments"`
	GrossCents     int64   `json:"gross_cents"`
	RefundsCents   int64   `json:"refunds_cents"`
	// NetCents is gross minus refunds and can be negative.
	NetCents int64 `json:"net_cents"`
}

// RevenueSummary is the cash-basis revenue of a range (U2): charges by charge
// date, refunds by refund date.
type RevenueSummary struct {
	From          string        `json:"from"`
	To            string        `json:"to"`
	Lines         []RevenueLine `json:"lines"`
	TotalNetCents int64         `json:"total_net_cents"`
}

// Payment kinds and stay credential kinds the revenue lines group by.
const (
	kindReservationFee = "reservation_fee"
	kindParkingFee     = "parking_fee"
	credTicket         = "ticket"
	credReservation    = "reservation"
)

// round4 rounds half away from zero to four decimals (A7).
func round4(v float64) float64 { return math.Round(v*1e4) / 1e4 }

// noShowRate is expired_no_show over the outcomes, nil without outcomes.
func noShowRate(c ReservationCounters) *float64 {
	denom := c.Completed + c.ExpiredNoShow
	if denom == 0 {
		return nil
	}
	v := round4(float64(c.ExpiredNoShow) / float64(denom))
	return &v
}

func (c *ReservationCounters) add(o ReservationCounters) {
	c.Created += o.Created
	c.Confirmed += o.Confirmed
	c.CancelledWithRefund += o.CancelledWithRefund
	c.CancelledWithoutRefund += o.CancelledWithoutRefund
	c.Completed += o.Completed
	c.ExpiredNoShow += o.ExpiredNoShow
	c.FeeRevenueCents += o.FeeRevenueCents
}

// ReservationStatusCounts are the Q1 counters of the reservations that are in
// one status now. They sit beside the M4 counters, which keep their meaning.
type ReservationStatusCounts struct {
	PendingPayment  int64 `json:"pending_payment"`
	AwaitingArrival int64 `json:"awaiting_arrival"` // status confirmed
	CheckedIn       int64 `json:"checked_in"`
	ExpiredUnpaid   int64 `json:"expired_unpaid"`
}

func (c *ReservationStatusCounts) add(o ReservationStatusCounts) {
	c.PendingPayment += o.PendingPayment
	c.AwaitingArrival += o.AwaitingArrival
	c.CheckedIn += o.CheckedIn
	c.ExpiredUnpaid += o.ExpiredUnpaid
}

// ReservationPeriod is the cohort created in one period of a grouped report.
// The first and last period can be partial: the dates are clipped to the range.
type ReservationPeriod struct {
	PeriodStart string `json:"period_start"`
	PeriodEnd   string `json:"period_end"`
	ReservationCounters
	ReservationStatusCounts
}

// ReservationPeriodTotals are the sums of the periods plus the no-show rate.
type ReservationPeriodTotals struct {
	ReservationCounters
	ReservationStatusCounts
	NoShowRate *float64 `json:"no_show_rate"`
}

// ReservationPeriods is the grouped reservation report (D8): every period of
// the range appears, with zeros when empty.
type ReservationPeriods struct {
	From    string                  `json:"from"`
	To      string                  `json:"to"`
	Group   string                  `json:"group"`
	Totals  ReservationPeriodTotals `json:"totals"`
	Periods []ReservationPeriod     `json:"periods"`
}

// Legacy is the M4 view of the same rows: one day per period and the M4
// counters only. It is meaningful when the periods are days.
func (v ReservationPeriods) Legacy() ReservationMetrics {
	days := make([]ReservationDay, 0, len(v.Periods))
	for _, p := range v.Periods {
		days = append(days, ReservationDay{Date: p.PeriodStart, ReservationCounters: p.ReservationCounters})
	}
	return ReservationMetrics{
		From: v.From, To: v.To,
		Totals: ReservationTotals{ReservationCounters: v.Totals.ReservationCounters, NoShowRate: v.Totals.NoShowRate},
		Days:   days,
	}
}

// periodBounds returns the first and last calendar day of the period that
// starts on or contains d, for unit day, week (Monday start, as date_trunc) or
// month.
func periodBounds(unit string, d time.Time) (first, last time.Time) {
	switch unit {
	case "week":
		first = d.AddDate(0, 0, -((int(d.Weekday()) + 6) % 7))
		return first, first.AddDate(0, 0, 6)
	case "month":
		first = time.Date(d.Year(), d.Month(), 1, 0, 0, 0, 0, time.UTC)
		return first, first.AddDate(0, 1, -1)
	default:
		return d, d
	}
}

// textArg keeps an empty filter nil: the query reads nil as "no filter" through
// coalesce(cardinality(...), 0) (D5).
func textArg(v []string) []string {
	if len(v) == 0 {
		return nil
	}
	return v
}

// loadReservationPeriods reads the cohort grouped by f.Group (day when empty).
// The periods walk the range on UTC calendar dates, as r.From is a local
// midnight and the query's period is the local date.
func loadReservationPeriods(ctx context.Context, q *dbgen.Queries, lot admin.Lot, r Range, f Filters) (ReservationPeriods, error) {
	unit := f.Group
	if unit == "" {
		unit = "day"
	}
	rows, err := q.ReservationCohort(ctx, dbgen.ReservationCohortParams{
		Unit: unit, Tz: lot.Timezone.String(), LotID: lot.ID, StartAt: tstz(r.Start), EndAt: tstz(r.End),
		Statuses: textArg(f.Statuses), RefundReasons: textArg(f.RefundReasons),
	})
	if err != nil {
		return ReservationPeriods{}, fmt.Errorf("analytics: reservation cohort: %w", err)
	}
	byPeriod := make(map[string]ReservationPeriod, len(rows))
	for _, row := range rows {
		byPeriod[row.Period.Time.Format(time.DateOnly)] = ReservationPeriod{
			ReservationCounters: ReservationCounters{
				Created: row.Created, Confirmed: row.Confirmed,
				CancelledWithRefund: row.CancelledWithRefund, CancelledWithoutRefund: row.CancelledWithoutRefund,
				Completed: row.Completed, ExpiredNoShow: row.ExpiredNoShow, FeeRevenueCents: row.FeeRevenueCents,
			},
			ReservationStatusCounts: ReservationStatusCounts{
				PendingPayment: row.PendingPayment, AwaitingArrival: row.AwaitingArrival,
				CheckedIn: row.CheckedIn, ExpiredUnpaid: row.ExpiredUnpaid,
			},
		}
	}
	from := time.Date(r.From.Year(), r.From.Month(), r.From.Day(), 0, 0, 0, 0, time.UTC)
	to := time.Date(r.To.Year(), r.To.Month(), r.To.Day(), 0, 0, 0, 0, time.UTC)
	var periods []ReservationPeriod
	var totals ReservationPeriodTotals
	for d := from; !d.After(to); {
		first, last := periodBounds(unit, d)
		p := byPeriod[first.Format(time.DateOnly)]
		p.PeriodStart = laterOf(first, from).Format(time.DateOnly)
		p.PeriodEnd = earlierOf(last, to).Format(time.DateOnly)
		periods = append(periods, p)
		totals.ReservationCounters.add(p.ReservationCounters)
		totals.ReservationStatusCounts.add(p.ReservationStatusCounts)
		d = last.AddDate(0, 0, 1)
	}
	totals.NoShowRate = noShowRate(totals.ReservationCounters)
	return ReservationPeriods{
		From: r.From.Format(time.DateOnly), To: r.To.Format(time.DateOnly), Group: unit,
		Totals: totals, Periods: periods,
	}, nil
}

// loadReservations is the no-group view: the M4 shape with the filters applied.
func loadReservations(ctx context.Context, q *dbgen.Queries, lot admin.Lot, r Range, f Filters) (ReservationMetrics, error) {
	f.Group = "day"
	v, err := loadReservationPeriods(ctx, q, lot, r, f)
	if err != nil {
		return ReservationMetrics{}, err
	}
	return v.Legacy(), nil
}

// lineIndex maps a payment group to its fixed line (A9), or -1 for a group
// without one, such as employee-card stays.
func lineIndex(kind, credential string) int {
	switch {
	case kind == kindReservationFee:
		return 0
	case kind == kindParkingFee && credential == credTicket:
		return 1
	case kind == kindParkingFee && credential == credReservation:
		return 2
	default:
		return -1
	}
}

func loadRevenue(ctx context.Context, q *dbgen.Queries, lot admin.Lot, r Range, _ Filters) (RevenueSummary, error) {
	gross, err := q.RevenueGross(ctx, dbgen.RevenueGrossParams{
		LotID: lot.ID, StartAt: tstz(r.Start), EndAt: tstz(r.End),
	})
	if err != nil {
		return RevenueSummary{}, fmt.Errorf("analytics: revenue gross: %w", err)
	}
	refunds, err := q.RevenueRefunds(ctx, dbgen.RevenueRefundsParams{
		LotID: lot.ID, StartAt: tstz(r.Start), EndAt: tstz(r.End),
	})
	if err != nil {
		return RevenueSummary{}, fmt.Errorf("analytics: revenue refunds: %w", err)
	}
	ticket, reservation := credTicket, credReservation
	lines := []RevenueLine{
		{Kind: kindReservationFee},
		{Kind: kindParkingFee, CredentialKind: &ticket},
		{Kind: kindParkingFee, CredentialKind: &reservation},
	}
	for _, g := range gross {
		if i := lineIndex(g.Kind, g.CredentialKind); i >= 0 {
			lines[i].Payments += g.Payments
			lines[i].GrossCents += g.GrossCents
		}
	}
	for _, rf := range refunds {
		if i := lineIndex(rf.Kind, rf.CredentialKind); i >= 0 {
			lines[i].RefundsCents += rf.RefundsCents
		}
	}
	var total int64
	for i := range lines {
		lines[i].NetCents = lines[i].GrossCents - lines[i].RefundsCents
		total += lines[i].NetCents
	}
	return RevenueSummary{
		From: r.From.Format(time.DateOnly), To: r.To.Format(time.DateOnly),
		Lines: lines, TotalNetCents: total,
	}, nil
}

func laterOf(a, b time.Time) time.Time {
	if a.After(b) {
		return a
	}
	return b
}

func earlierOf(a, b time.Time) time.Time {
	if a.Before(b) {
		return a
	}
	return b
}
