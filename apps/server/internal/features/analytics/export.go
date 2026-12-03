package analytics

import (
	"bytes"
	"context"
	"fmt"
	"time"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/authz"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/admin"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/audit"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database/dbgen"
)

// Table names one analytics CSV table (A11). The values are the
// ANALYTICS_TABLES of the contract, the audit entity_id and the file name part.
type Table string

// The five CSV tables.
const (
	TableOccupancy    Table = "occupancy"
	TableHeatmap      Table = "heatmap"
	TablePeaks        Table = "peaks"
	TableReservations Table = "reservations"
	TableRevenue      Table = "revenue"
)

// csvTable is a header and its rows, ready for WriteCSV.
type csvTable struct {
	header []string
	rows   [][]Cell
}

// Export builds the CSV of table t for the range and audits the download in
// the same transaction (A12, M4-34): the read, then one analytics.exported row.
// It returns the buffered body and the file name. The filters reach the loaders,
// the audit row records the counting ones (D10) and the file name carries their
// suffix (D11).
func (s *Service) Export(ctx context.Context, p authz.Principal, t Table, r Range, f Filters) (body []byte, filename string, err error) {
	err = s.read(ctx, p, func(ctx context.Context, q *dbgen.Queries, lot admin.Lot) error {
		tbl, err := loadTable(ctx, q, lot, t, r, f)
		if err != nil {
			return err
		}
		var buf bytes.Buffer
		if err := WriteCSV(&buf, tbl.header, tbl.rows); err != nil {
			return fmt.Errorf("analytics: write csv: %w", err)
		}
		uid := p.UserID
		if err := s.audit.Record(ctx, audit.Entry{
			Action: audit.AnalyticsExported, Actor: audit.ActorAdmin, ActorUserID: &uid,
			EntityType: "analytics", EntityID: string(t),
			After: map[string]any{
				"table":   string(t),
				"from":    r.From.Format(time.DateOnly),
				"to":      r.To.Format(time.DateOnly),
				"rows":    len(tbl.rows),
				"filters": f.Audit(t),
			},
		}); err != nil {
			return err
		}
		body = buf.Bytes()
		return nil
	})
	if err != nil {
		return nil, "", err
	}
	return body, f.FileStem(t, r) + ".csv", nil
}

func loadTable(ctx context.Context, q *dbgen.Queries, lot admin.Lot, t Table, r Range, f Filters) (csvTable, error) {
	switch t {
	case TableOccupancy:
		v, err := loadOccupancy(ctx, q, lot, r, f)
		if err != nil {
			return csvTable{}, err
		}
		return occupancyTable(v, lot)
	case TableHeatmap:
		v, err := loadHeatmap(ctx, q, lot, r, f)
		if err != nil {
			return csvTable{}, err
		}
		return heatmapTable(v), nil
	case TablePeaks:
		v, err := loadPeaks(ctx, q, lot, r, f)
		if err != nil {
			return csvTable{}, err
		}
		return peaksTable(v), nil
	case TableReservations:
		v, err := loadReservationPeriods(ctx, q, lot, r, f)
		if err != nil {
			return csvTable{}, err
		}
		return reservationsTable(v), nil
	case TableRevenue:
		v, err := loadRevenueReport(ctx, q, lot, r, f)
		if err != nil {
			return csvTable{}, err
		}
		return revenueTable(v), nil
	default:
		return csvTable{}, fmt.Errorf("analytics: unknown table %q", t)
	}
}

func occupancyTable(v OccupancyHistory, lot admin.Lot) (csvTable, error) {
	tbl := csvTable{header: []string{
		"bucket_start", "occupied_avg", "available_avg", "effective_capacity_avg", "occupancy_pct", "samples",
	}}
	for _, p := range v.Points {
		at, err := time.Parse(time.RFC3339, p.BucketStart)
		if err != nil {
			return csvTable{}, fmt.Errorf("analytics: bucket start %q: %w", p.BucketStart, err)
		}
		tbl.rows = append(tbl.rows, []Cell{
			TimeIn(at, lot.Timezone), Dec(p.OccupiedAvg, 1), Dec(p.AvailableAvg, 1),
			Dec(p.EffectiveCapacityAvg, 1), NullableDec(p.OccupancyPct, 1), Int(p.Samples),
		})
	}
	return tbl, nil
}

func heatmapTable(v Heatmap) csvTable {
	tbl := csvTable{header: []string{"weekday", "hour", "occupancy_pct", "samples"}}
	for _, c := range v.Cells {
		tbl.rows = append(tbl.rows, []Cell{
			Int(int64(c.Weekday)), Int(int64(c.Hour)), NullableDec(c.OccupancyPct, 1), Int(c.Samples),
		})
	}
	return tbl
}

func peaksTable(v Peaks) csvTable {
	tbl := csvTable{header: []string{"rank", "weekday", "hour", "occupancy_pct", "samples", "times_full"}}
	full := Int(int64(v.TimesFull))
	for _, c := range v.Cells {
		tbl.rows = append(tbl.rows, []Cell{
			Int(int64(c.Rank)), Int(int64(c.Weekday)), Int(int64(c.Hour)), Dec(c.OccupancyPct, 1), Int(c.Samples), full,
		})
	}
	// Without a ranked cell the figure still has a row (D6).
	if len(v.Cells) == 0 {
		tbl.rows = append(tbl.rows, []Cell{{}, {}, {}, {}, {}, full})
	}
	return tbl
}

// reservationsTable has a stable column set whatever the filters (D8): a
// filtered-out status shows 0. Without a group the rows are days.
func reservationsTable(v ReservationPeriods) csvTable {
	tbl := csvTable{header: []string{
		"period_start", "period_end", "created", "confirmed", "pending_payment", "awaiting_arrival",
		"checked_in", "completed", "cancelled_with_refund", "cancelled_without_refund", "expired_unpaid",
		"expired_no_show", "fee_revenue_cents", "fee_revenue_dop",
	}}
	for _, p := range v.Periods {
		tbl.rows = append(tbl.rows, []Cell{
			Cell{s: p.PeriodStart}, Cell{s: p.PeriodEnd}, Int(p.Created), Int(p.Confirmed),
			Int(p.PendingPayment), Int(p.AwaitingArrival), Int(p.CheckedIn), Int(p.Completed),
			Int(p.CancelledWithRefund), Int(p.CancelledWithoutRefund), Int(p.ExpiredUnpaid),
			Int(p.ExpiredNoShow), Int(p.FeeRevenueCents), DOP(p.FeeRevenueCents),
		})
	}
	return tbl
}

// revenueTable has three rows per period, always (D9). Without a group there is
// one period, the range.
func revenueTable(v RevenueReport) csvTable {
	tbl := csvTable{header: []string{
		"period_start", "period_end", "kind", "credential_kind", "payments", "gross_cents", "refunds_cents",
		"net_cents", "net_dop",
	}}
	for _, p := range v.Periods {
		for _, l := range p.Lines {
			cred := Cell{} // null is empty
			if l.CredentialKind != nil {
				cred = Text(*l.CredentialKind)
			}
			tbl.rows = append(tbl.rows, []Cell{
				Cell{s: p.PeriodStart}, Cell{s: p.PeriodEnd}, Text(l.Kind), cred, Int(l.Payments),
				Int(l.GrossCents), Int(l.RefundsCents), Int(l.NetCents), DOP(l.NetCents),
			})
		}
	}
	return tbl
}
