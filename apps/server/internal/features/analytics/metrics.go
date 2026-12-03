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

func loadReservations(ctx context.Context, q *dbgen.Queries, lot admin.Lot, r Range, _ Filters) (ReservationMetrics, error) {
	rows, err := q.ReservationCohortByDay(ctx, dbgen.ReservationCohortByDayParams{
		Tz: lot.Timezone.String(), LotID: lot.ID, StartAt: tstz(r.Start), EndAt: tstz(r.End),
	})
	if err != nil {
		return ReservationMetrics{}, fmt.Errorf("analytics: reservation cohort: %w", err)
	}
	byDay := make(map[string]ReservationCounters, len(rows))
	for _, row := range rows {
		byDay[row.Day.Time.Format(time.DateOnly)] = ReservationCounters{
			Created: row.Created, Confirmed: row.Confirmed,
			CancelledWithRefund: row.CancelledWithRefund, CancelledWithoutRefund: row.CancelledWithoutRefund,
			Completed: row.Completed, ExpiredNoShow: row.ExpiredNoShow, FeeRevenueCents: row.FeeRevenueCents,
		}
	}
	days := make([]ReservationDay, 0, r.Days)
	var totals ReservationCounters
	// Calendar arithmetic on UTC dates: r.From is a local midnight, and the
	// query's day is the local date.
	d := time.Date(r.From.Year(), r.From.Month(), r.From.Day(), 0, 0, 0, 0, time.UTC)
	for range r.Days {
		key := d.Format(time.DateOnly)
		c := byDay[key]
		days = append(days, ReservationDay{Date: key, ReservationCounters: c})
		totals.add(c)
		d = d.AddDate(0, 0, 1)
	}
	return ReservationMetrics{
		From: r.From.Format(time.DateOnly), To: r.To.Format(time.DateOnly),
		Totals: ReservationTotals{ReservationCounters: totals, NoShowRate: noShowRate(totals)},
		Days:   days,
	}, nil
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
