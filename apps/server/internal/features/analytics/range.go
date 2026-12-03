// Package analytics holds the admin analytics rules: report ranges, bucket
// resolution, full-lot runs and the CSV writer.
package analytics

import (
	"strconv"
	"time"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/apperr"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/errcodes"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/keyset"
)

const (
	// defaultSpanDays is the default range: 8 weeks ending today (A2).
	defaultSpanDays = 56
	// maxSpanDays is the longest range a report accepts (A2).
	maxSpanDays = 366

	defaultPeaksN = 5
	maxPeaksN     = 20
)

// Granularity is the bucket size a time series is returned in.
type Granularity string

// The bucket sizes: the three automatic ones (A3) and the explicit weekly one (D4).
const (
	Gran5m Granularity = "5m"
	Gran1h Granularity = "1h"
	Gran1d Granularity = "1d"
	Gran1w Granularity = "1w"
)

// Range is a validated report range in the lot time zone.
type Range struct {
	// From and To are local midnights; To is the last day, inclusive.
	From, To time.Time
	// Start and End are the UTC instants of [from 00:00, to+1 00:00).
	Start, End time.Time
	// Days is the inclusive day count.
	Days int
}

// ParseRange applies the A2 defaults and checks, in this order (F17): the
// pattern of from then to, then order, too_long and future.
func ParseRange(fromRaw, toRaw string, now time.Time, loc *time.Location) (Range, error) {
	from, err := parseDay("from", fromRaw, loc)
	if err != nil {
		return Range{}, err
	}
	to, err := parseDay("to", toRaw, loc)
	if err != nil {
		return Range{}, err
	}
	ln := now.In(loc)
	today := time.Date(ln.Year(), ln.Month(), ln.Day(), 0, 0, 0, 0, loc)
	if to == nil {
		to = &today
	}
	if from == nil {
		f := addDays(*to, -(defaultSpanDays - 1), loc)
		from = &f
	}
	if to.Before(*from) {
		return Range{}, rangeInvalid("order")
	}
	days := dayCount(*from, *to)
	if days > maxSpanDays {
		return Range{}, rangeInvalid("too_long")
	}
	if to.After(today) {
		return Range{}, rangeInvalid("future")
	}
	return Range{
		From: *from, To: *to,
		Start: from.UTC(), End: addDays(*to, 1, loc).UTC(),
		Days: days,
	}, nil
}

func parseDay(field, raw string, loc *time.Location) (*time.Time, error) {
	if raw == "" {
		return nil, nil
	}
	d, err := time.ParseInLocation(time.DateOnly, raw, loc)
	if err != nil {
		return nil, keyset.FieldError(field, "pattern", "YYYY-MM-DD")
	}
	return &d, nil
}

// addDays moves a local midnight by whole calendar days, never by 24 h.
func addDays(t time.Time, n int, loc *time.Location) time.Time {
	return time.Date(t.Year(), t.Month(), t.Day()+n, 0, 0, 0, 0, loc)
}

// dayCount is the inclusive number of calendar days from a to b.
func dayCount(a, b time.Time) int {
	au := time.Date(a.Year(), a.Month(), a.Day(), 0, 0, 0, 0, time.UTC)
	bu := time.Date(b.Year(), b.Month(), b.Day(), 0, 0, 0, 0, time.UTC)
	return int(bu.Sub(au)/(24*time.Hour)) + 1
}

func rangeInvalid(reason string) error {
	return apperr.Invalid(errcodes.AnalyticsRangeInvalid).
		WithDetails(map[string]any{"reason": reason})
}

// FileStem is the CSV file name without extension.
func (r Range) FileStem(table string) string {
	return "mypark-" + table + "-" + r.From.Format(time.DateOnly) + "-" + r.To.Format(time.DateOnly)
}

// ResolutionFor picks the bucket size from the inclusive day count (A3).
func ResolutionFor(days int) Granularity {
	switch {
	case days <= 2:
		return Gran5m
	case days <= 31:
		return Gran1h
	default:
		return Gran1d
	}
}

// ParsePeaksN reads the peaks `n` query value: empty is 5, else 1..20.
func ParsePeaksN(raw string) (int, error) {
	if raw == "" {
		return defaultPeaksN, nil
	}
	n, err := strconv.Atoi(raw)
	if err != nil {
		return 0, keyset.FieldError("n", "pattern", "")
	}
	if n < 1 {
		return 0, keyset.FieldError("n", "min", "1")
	}
	if n > maxPeaksN {
		return 0, keyset.FieldError("n", "max", strconv.Itoa(maxPeaksN))
	}
	return n, nil
}
