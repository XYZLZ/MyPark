package analytics

import (
	"context"
	"fmt"
	"math"
	"sort"
	"time"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/XYZLZ/MyPark/apps/server/internal/features/admin"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database/dbgen"
)

// OccupancyBucket is one non-empty bucket of the occupancy history.
type OccupancyBucket struct {
	BucketStart          string   `json:"bucket_start"`
	OccupiedAvg          float64  `json:"occupied_avg"`
	AvailableAvg         float64  `json:"available_avg"`
	EffectiveCapacityAvg float64  `json:"effective_capacity_avg"`
	OccupancyPct         *float64 `json:"occupancy_pct"`
	Samples              int64    `json:"samples"`
}

// OccupancyHistory is the occupancy time series of a range. A bucket with no
// snapshot is absent, so a client draws a break (A4).
type OccupancyHistory struct {
	From        string            `json:"from"`
	To          string            `json:"to"`
	Granularity Granularity       `json:"granularity"`
	Points      []OccupancyBucket `json:"points"`
}

// HeatmapCell is one weekday-by-hour cell. OccupancyPct is nil without a
// usable snapshot.
type HeatmapCell struct {
	Weekday      int      `json:"weekday"`
	Hour         int      `json:"hour"`
	OccupancyPct *float64 `json:"occupancy_pct"`
	Samples      int64    `json:"samples"`
}

// Heatmap holds the 168 cells, weekday 1..7 then hour 0..23 (A5).
type Heatmap struct {
	From  string        `json:"from"`
	To    string        `json:"to"`
	Cells []HeatmapCell `json:"cells"`
}

// PeakCell is a ranked busy cell.
type PeakCell struct {
	Rank         int     `json:"rank"`
	Weekday      int     `json:"weekday"`
	Hour         int     `json:"hour"`
	OccupancyPct float64 `json:"occupancy_pct"`
	Samples      int64   `json:"samples"`
}

// Peaks is the busiest cells of a range and its full-lot count.
type Peaks struct {
	From      string     `json:"from"`
	To        string     `json:"to"`
	N         int        `json:"n"`
	Cells     []PeakCell `json:"cells"`
	TimesFull int        `json:"times_full"`
}

const (
	heatmapWeekdays = 7
	heatmapHours    = 24
)

// round1 rounds half away from zero to one decimal (A4).
func round1(v float64) float64 { return math.Round(v*10) / 10 }

// pct turns a ratio sum over n usable snapshots into a percentage with one
// decimal, or nil when no snapshot had a capacity.
func pct(ratioSum float64, n int64) *float64 {
	if n == 0 {
		return nil
	}
	v := round1(100 * ratioSum / float64(n))
	return &v
}

// unitFor maps a resolution to the date_trunc unit. The 5m resolution keeps
// the raw points: the worker writes one snapshot per 5 minutes, so each
// minute bucket holds one.
func unitFor(g Granularity) string {
	switch g {
	case Gran1h:
		return "hour"
	case Gran1w:
		return "week"
	case Gran1d:
		return "day"
	default:
		return "minute"
	}
}

func tstz(t time.Time) pgtype.Timestamptz { return pgtype.Timestamptz{Time: t, Valid: true} }

// weekdayArg converts the filter to the SQL parameter. nil stays nil: the query
// reads it as "every day" through coalesce(cardinality(...), 0) (D5).
func weekdayArg(days []int) []int32 {
	if len(days) == 0 {
		return nil
	}
	out := make([]int32, len(days))
	for i, d := range days {
		out[i] = int32(d)
	}
	return out
}

func loadOccupancy(ctx context.Context, q *dbgen.Queries, lot admin.Lot, r Range, f Filters) (OccupancyHistory, error) {
	gran := f.Granularity(r)
	rows, err := q.OccupancyBuckets(ctx, dbgen.OccupancyBucketsParams{
		Tz: lot.Timezone.String(), Unit: unitFor(gran), LotID: lot.ID,
		StartAt: tstz(r.Start), EndAt: tstz(r.End),
		Weekdays: weekdayArg(f.Weekdays), HourFrom: int32(f.HourFrom), HourTo: int32(f.HourTo),
	})
	if err != nil {
		return OccupancyHistory{}, fmt.Errorf("analytics: occupancy buckets: %w", err)
	}
	points := make([]OccupancyBucket, 0, len(rows))
	for _, row := range rows {
		points = append(points, OccupancyBucket{
			BucketStart:          row.BucketStart.Time.UTC().Format(time.RFC3339),
			OccupiedAvg:          round1(row.OccupiedAvg),
			AvailableAvg:         round1(row.AvailableAvg),
			EffectiveCapacityAvg: round1(row.EffectiveCapacityAvg),
			OccupancyPct:         pct(row.RatioSum, row.RatioN),
			Samples:              row.Samples,
		})
	}
	return OccupancyHistory{
		From: r.From.Format(time.DateOnly), To: r.To.Format(time.DateOnly),
		Granularity: gran, Points: points,
	}, nil
}

func loadHeatmap(ctx context.Context, q *dbgen.Queries, lot admin.Lot, r Range, f Filters) (Heatmap, error) {
	rows, err := q.HeatmapCells(ctx, dbgen.HeatmapCellsParams{
		Tz: lot.Timezone.String(), LotID: lot.ID,
		StartAt: tstz(r.Start), EndAt: tstz(r.End),
		Weekdays: weekdayArg(f.Weekdays), HourFrom: int32(f.HourFrom), HourTo: int32(f.HourTo),
	})
	if err != nil {
		return Heatmap{}, fmt.Errorf("analytics: heatmap cells: %w", err)
	}
	cells := make([]HeatmapCell, 0, heatmapWeekdays*heatmapHours)
	for wd := 1; wd <= heatmapWeekdays; wd++ {
		for h := range heatmapHours {
			cells = append(cells, HeatmapCell{Weekday: wd, Hour: h})
		}
	}
	for _, row := range rows {
		i := (int(row.Weekday)-1)*heatmapHours + int(row.Hour)
		if i < 0 || i >= len(cells) {
			return Heatmap{}, fmt.Errorf("analytics: heatmap cell (%d, %d) out of range", row.Weekday, row.Hour)
		}
		cells[i].OccupancyPct = pct(row.RatioSum, row.RatioN)
		cells[i].Samples = row.Samples
	}
	return Heatmap{From: r.From.Format(time.DateOnly), To: r.To.Format(time.DateOnly), Cells: cells}, nil
}

func loadPeaks(ctx context.Context, q *dbgen.Queries, lot admin.Lot, r Range, f Filters) (Peaks, error) {
	// Peaks read the weekday filter only (D5): the hour window never applies.
	pf := f
	pf.HourFrom, pf.HourTo = 0, HourToMax
	hm, err := loadHeatmap(ctx, q, lot, r, pf)
	if err != nil {
		return Peaks{}, err
	}
	zero, err := q.ZeroAvailableAt(ctx, dbgen.ZeroAvailableAtParams{
		LotID: lot.ID, StartAt: tstz(r.Start), EndAt: tstz(r.End),
		Tz: lot.Timezone.String(), Weekdays: weekdayArg(f.Weekdays), HourFrom: 0, HourTo: HourToMax,
	})
	if err != nil {
		return Peaks{}, fmt.Errorf("analytics: zero available: %w", err)
	}
	instants := make([]time.Time, len(zero))
	for i, z := range zero {
		instants[i] = z.Time
	}
	return Peaks{
		From: hm.From, To: hm.To, N: f.N,
		Cells: topCells(hm.Cells, f.N), TimesFull: CountFullRuns(instants),
	}, nil
}

// topCells ranks the non-empty cells by percentage descending, then weekday
// and hour ascending (A5), and keeps the first n.
func topCells(cells []HeatmapCell, n int) []PeakCell {
	ranked := make([]HeatmapCell, 0, len(cells))
	for _, c := range cells {
		if c.OccupancyPct != nil {
			ranked = append(ranked, c)
		}
	}
	sort.SliceStable(ranked, func(i, j int) bool {
		a, b := ranked[i], ranked[j]
		if *a.OccupancyPct != *b.OccupancyPct {
			return *a.OccupancyPct > *b.OccupancyPct
		}
		if a.Weekday != b.Weekday {
			return a.Weekday < b.Weekday
		}
		return a.Hour < b.Hour
	})
	out := make([]PeakCell, 0, min(n, len(ranked)))
	for i, c := range ranked {
		if i >= n {
			break
		}
		out = append(out, PeakCell{
			Rank: i + 1, Weekday: c.Weekday, Hour: c.Hour,
			OccupancyPct: *c.OccupancyPct, Samples: c.Samples,
		})
	}
	return out
}
