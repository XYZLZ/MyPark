package analytics

import (
	"errors"
	"testing"
	"time"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/apperr"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/errcodes"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/validation"
)

func lotLoc(t *testing.T) *time.Location {
	t.Helper()
	loc, err := time.LoadLocation("America/Santo_Domingo")
	if err != nil {
		t.Fatal(err)
	}
	return loc
}

func utc(s string) time.Time {
	t, err := time.Parse(time.RFC3339, s)
	if err != nil {
		panic(err)
	}
	return t
}

func rangeReason(t *testing.T, err error) string {
	t.Helper()
	var ae *apperr.Error
	if !errors.As(err, &ae) || ae.Code != errcodes.AnalyticsRangeInvalid || ae.Kind != apperr.KindInvalid {
		t.Fatalf("want 422 analytics.range_invalid, got %v", err)
	}
	r, _ := ae.Details["reason"].(string)
	return r
}

func TestParseRange(t *testing.T) {
	loc := lotLoc(t)
	now := utc("2026-11-26T15:00:00Z")

	ok := []struct {
		name, from, to     string
		wantFrom, wantTo   string
		wantStart, wantEnd string
		wantDays           int
	}{
		{"defaults", "", "", "2026-10-02", "2026-11-26", "2026-10-02T04:00:00Z", "2026-11-27T04:00:00Z", 56},
		{"one day", "2026-11-23", "2026-11-23", "2026-11-23", "2026-11-23", "2026-11-23T04:00:00Z", "2026-11-24T04:00:00Z", 1},
		{"only from", "2026-11-01", "", "2026-11-01", "2026-11-26", "2026-11-01T04:00:00Z", "2026-11-27T04:00:00Z", 26},
		{"only to", "", "2026-11-10", "2026-09-16", "2026-11-10", "2026-09-16T04:00:00Z", "2026-11-11T04:00:00Z", 56},
		{"366 days", "2025-11-26", "2026-11-26", "2025-11-26", "2026-11-26", "2025-11-26T04:00:00Z", "2026-11-27T04:00:00Z", 366},
	}
	for _, c := range ok {
		t.Run(c.name, func(t *testing.T) {
			r, err := ParseRange(c.from, c.to, now, loc)
			if err != nil {
				t.Fatal(err)
			}
			if got := r.From.Format(time.DateOnly); got != c.wantFrom {
				t.Errorf("From = %s, want %s", got, c.wantFrom)
			}
			if got := r.To.Format(time.DateOnly); got != c.wantTo {
				t.Errorf("To = %s, want %s", got, c.wantTo)
			}
			if !r.Start.Equal(utc(c.wantStart)) || !r.End.Equal(utc(c.wantEnd)) {
				t.Errorf("[Start,End) = [%s,%s), want [%s,%s)", r.Start.UTC(), r.End.UTC(), c.wantStart, c.wantEnd)
			}
			if r.Days != c.wantDays {
				t.Errorf("Days = %d, want %d", r.Days, c.wantDays)
			}
		})
	}

	bad := []struct{ name, from, to, reason string }{
		{"too long", "2025-11-25", "2026-11-26", "too_long"},
		{"order", "2026-11-24", "2026-11-23", "order"},
		{"future", "", "2026-11-27", "future"},
		{"order beats future", "2026-11-28", "2026-11-27", "order"},
		{"too long beats future", "2025-01-01", "2026-11-27", "too_long"},
	}
	for _, c := range bad {
		t.Run(c.name, func(t *testing.T) {
			_, err := ParseRange(c.from, c.to, now, loc)
			if got := rangeReason(t, err); got != c.reason {
				t.Errorf("reason = %q, want %q", got, c.reason)
			}
		})
	}
}

func TestParseRange_Pattern(t *testing.T) {
	loc := lotLoc(t)
	now := utc("2026-11-26T15:00:00Z")
	for _, c := range []struct{ name, from, to, field string }{
		{"bad from", "2026-13-01", "", "from"},
		{"bad to", "", "nope", "to"},
		{"from reported first", "x", "y", "from"},
		{"pattern beats order", "2026-11-24", "2026-1-23", "to"},
	} {
		t.Run(c.name, func(t *testing.T) {
			_, err := ParseRange(c.from, c.to, now, loc)
			var ve *validation.Error
			if !errors.As(err, &ve) || len(ve.Fields) != 1 {
				t.Fatalf("want validation error, got %v", err)
			}
			f := ve.Fields[0]
			if f.Field != c.field || f.Rule != "pattern" || f.Param != "YYYY-MM-DD" {
				t.Errorf("field = %+v", f)
			}
		})
	}
}

func TestParseRange_LateEveningIsStillToday(t *testing.T) {
	loc := lotLoc(t)
	now := utc("2026-11-27T03:30:00Z") // 23:30 on 2026-11-26 in the lot
	r, err := ParseRange("", "", now, loc)
	if err != nil {
		t.Fatal(err)
	}
	if got := r.To.Format(time.DateOnly); got != "2026-11-26" {
		t.Errorf("default To = %s, want 2026-11-26", got)
	}
	_, err = ParseRange("", "2026-11-27", now, loc)
	if got := rangeReason(t, err); got != "future" {
		t.Errorf("reason = %q, want future", got)
	}
}

func TestResolution(t *testing.T) {
	for days, want := range map[int]Granularity{1: Gran5m, 2: Gran5m, 3: Gran1h, 31: Gran1h, 32: Gran1d, 366: Gran1d} {
		if got := ResolutionFor(days); got != want {
			t.Errorf("ResolutionFor(%d) = %s, want %s", days, got, want)
		}
	}
}

func TestParsePeaksN(t *testing.T) {
	for raw, want := range map[string]int{"": 5, "1": 1, "20": 20, "7": 7} {
		got, err := ParsePeaksN(raw)
		if err != nil || got != want {
			t.Errorf("ParsePeaksN(%q) = %d, %v; want %d", raw, got, err, want)
		}
	}
	for raw, rule := range map[string]string{"0": "min", "21": "max", "x": "pattern", "-3": "min"} {
		_, err := ParsePeaksN(raw)
		var ve *validation.Error
		if !errors.As(err, &ve) || len(ve.Fields) != 1 {
			t.Fatalf("ParsePeaksN(%q): want validation error, got %v", raw, err)
		}
		f := ve.Fields[0]
		if f.Field != "n" || f.Rule != rule {
			t.Errorf("ParsePeaksN(%q) = %+v, want rule %s", raw, f, rule)
		}
		if rule == "min" && f.Param != "1" || rule == "max" && f.Param != "20" {
			t.Errorf("ParsePeaksN(%q) param = %q", raw, f.Param)
		}
	}
}

func TestRange_FileStem(t *testing.T) {
	loc := lotLoc(t)
	r, err := ParseRange("2026-11-23", "2026-11-24", utc("2026-11-26T15:00:00Z"), loc)
	if err != nil {
		t.Fatal(err)
	}
	if got := r.FileStem("heatmap"); got != "mypark-heatmap-2026-11-23-2026-11-24" {
		t.Errorf("FileStem = %q", got)
	}
}
