package analytics

import (
	"errors"
	"net/url"
	"reflect"
	"regexp"
	"testing"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/apperr"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/errcodes"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/validation"
)

var allTables = []Table{TableOccupancy, TableHeatmap, TablePeaks, TableReservations, TableRevenue}

func testRange(t *testing.T, from, to string) Range {
	t.Helper()
	r, err := ParseRange(from, to, utc("2026-11-26T15:00:00Z"), lotLoc(t))
	if err != nil {
		t.Fatal(err)
	}
	return r
}

func parseQ(t *testing.T, tbl Table, raw string) (Filters, error) {
	t.Helper()
	q, err := url.ParseQuery(raw)
	if err != nil {
		t.Fatal(err)
	}
	return ParseFilters(tbl, q, testRange(t, "2026-11-23", "2026-11-24"))
}

func mustParse(t *testing.T, tbl Table, raw string) Filters {
	t.Helper()
	f, err := parseQ(t, tbl, raw)
	if err != nil {
		t.Fatalf("ParseFilters(%s, %q): %v", tbl, raw, err)
	}
	return f
}

func fieldErr(t *testing.T, err error) validation.FieldError {
	t.Helper()
	var ve *validation.Error
	if !errors.As(err, &ve) || len(ve.Fields) != 1 {
		t.Fatalf("want one validation field error, got %v", err)
	}
	return ve.Fields[0]
}

func TestParseFilters_DefaultsAreNoFilter(t *testing.T) {
	for _, tbl := range allTables {
		f := mustParse(t, tbl, "")
		if want := noFilters(); !reflect.DeepEqual(f, want) {
			t.Errorf("%s: got %+v, want %+v", tbl, f, want)
		}
		if f.HourTo != 24 || f.N != 5 || f.HourFrom != 0 {
			t.Errorf("%s: defaults %+v", tbl, f)
		}
		if f.Narrowed(tbl) {
			t.Errorf("%s: Narrowed = true", tbl)
		}
		if got := f.Canonical(tbl); got != "" {
			t.Errorf("%s: Canonical = %q", tbl, got)
		}
		want := map[string]any{}
		if tbl == TablePeaks {
			want = map[string]any{"n": 5}
		}
		if got := f.Audit(tbl); !reflect.DeepEqual(got, want) {
			t.Errorf("%s: Audit = %v, want %v", tbl, got, want)
		}
	}
}

func TestParseFilters_Normalizes(t *testing.T) {
	allStatus := "pending_payment,confirmed,checked_in,completed,cancelled,expired_unpaid,expired_no_show"
	allReasons := "cancelled_before_arrival,none_after_arrival,facility_unavailable,facility_closed,admin_override"
	cases := []struct {
		name string
		tbl  Table
		q    string
		want func(f Filters) bool
	}{
		{"weekdays sorted unique", TableHeatmap, "weekdays=3,1,3", func(f Filters) bool { return reflect.DeepEqual(f.Weekdays, []int{1, 3}) }},
		{"all weekdays", TableHeatmap, "weekdays=1,2,3,4,5,6,7", func(f Filters) bool { return f.Weekdays == nil }},
		{"empty weekdays", TableHeatmap, "weekdays=", func(f Filters) bool { return f.Weekdays == nil }},
		{"all statuses", TableReservations, "status=" + allStatus, func(f Filters) bool { return f.Statuses == nil }},
		{"statuses in contract order", TableReservations, "status=completed,pending_payment", func(f Filters) bool {
			return reflect.DeepEqual(f.Statuses, []string{"pending_payment", "completed"})
		}},
		{"all sources", TableRevenue, "source=ticket,reservation,desk_ticket", func(f Filters) bool { return f.Sources == nil }},
		{"all methods", TableRevenue, "method=cash,gateway_sim", func(f Filters) bool { return f.Methods == nil }},
		{"hour defaults", TableHeatmap, "hour_from=0&hour_to=24", func(f Filters) bool { return f.HourFrom == 0 && f.HourTo == 24 && !f.Narrowed(TableHeatmap) }},
		{"all reasons stay", TableReservations, "refund_reason=" + allReasons, func(f Filters) bool { return len(f.RefundReasons) == 5 && f.Narrowed(TableReservations) }},
		{"revenue group none", TableRevenue, "group=none", func(f Filters) bool { return f.Group == "" && !f.Narrowed(TableRevenue) }},
		{"bucket", TableOccupancy, "bucket=1w", func(f Filters) bool { return f.Bucket == Gran1w }},
	}
	for _, c := range cases {
		f, err := parseQ(t, c.tbl, c.q)
		if err != nil {
			t.Errorf("%s: %v", c.name, err)
			continue
		}
		if !c.want(f) {
			t.Errorf("%s: got %+v", c.name, f)
		}
	}
}

func TestParseFilters_Rules(t *testing.T) {
	cases := []struct {
		tbl         Table
		q           string
		field, rule string
		param       string
	}{
		{TableHeatmap, "weekdays=0", "weekdays", "oneof", "1 2 3 4 5 6 7"},
		{TableHeatmap, "weekdays=1,,2", "weekdays", "oneof", "1 2 3 4 5 6 7"},
		{TableOccupancy, "bucket=2h", "bucket", "oneof", "5m 1h 1d 1w"},
		{TableHeatmap, "hour_from=x", "hour_from", "integer", ""},
		{TableHeatmap, "hour_from=24", "hour_from", "max", "23"},
		{TableHeatmap, "hour_from=-1", "hour_from", "min", "0"},
		{TableHeatmap, "hour_to=0", "hour_to", "min", "1"},
		{TableHeatmap, "hour_to=25", "hour_to", "max", "24"},
		{TableHeatmap, "hour_to=x", "hour_to", "integer", ""},
		{TableHeatmap, "hour_from=18&hour_to=8", "hour_to", "after", "hour_from"},
		{TableHeatmap, "hour_from=8&hour_to=8", "hour_to", "after", "hour_from"},
		{TableReservations, "status=open", "status", "oneof", "pending_payment confirmed checked_in completed cancelled expired_unpaid expired_no_show"},
		{TableReservations, "refund_reason=other", "refund_reason", "oneof", "cancelled_before_arrival none_after_arrival facility_unavailable facility_closed admin_override"},
		{TableReservations, "group=none", "group", "oneof", "day week month"},
		{TableRevenue, "group=year", "group", "oneof", "none day week month"},
		{TableRevenue, "source=card", "source", "oneof", "reservation ticket desk_ticket"},
		{TableRevenue, "method=none", "method", "oneof", "gateway_sim cash"},
		{TablePeaks, "n=0", "n", "min", "1"},
	}
	for _, c := range cases {
		_, err := parseQ(t, c.tbl, c.q)
		if err == nil {
			t.Errorf("%s %q: want error", c.tbl, c.q)
			continue
		}
		var ae *apperr.Error
		if !errors.As(err, &ae) || ae.Code != errcodes.ValidationFailed {
			t.Errorf("%s %q: want validation.failed, got %v", c.tbl, c.q, err)
			continue
		}
		got := fieldErr(t, err)
		if got.Field != c.field || got.Rule != c.rule || got.Param != c.param {
			t.Errorf("%s %q: got %+v, want %s/%s/%q", c.tbl, c.q, got, c.field, c.rule, c.param)
		}
	}
}

func TestParseFilters_OrderIsFixed(t *testing.T) {
	cases := []struct {
		tbl   Table
		q     string
		field string
	}{
		{TableOccupancy, "weekdays=9&bucket=2h", "bucket"},
		{TableOccupancy, "hour_to=x&weekdays=9", "weekdays"},
		{TablePeaks, "n=0&weekdays=9", "n"},
		{TableHeatmap, "hour_to=x&hour_from=y", "hour_from"},
		{TableRevenue, "method=none&source=card&group=year", "group"},
		{TableRevenue, "method=none&source=card", "source"},
	}
	for _, c := range cases {
		_, err := parseQ(t, c.tbl, c.q)
		if err == nil {
			t.Errorf("%q: want error", c.q)
			continue
		}
		if got := fieldErr(t, err).Field; got != c.field {
			t.Errorf("%q reported %q, want %q", c.q, got, c.field)
		}
	}
}

func TestParseFilters_IgnoresOtherTablesParams(t *testing.T) {
	for tbl, q := range map[Table]string{
		TablePeaks:     "hour_from=99&hour_to=x&bucket=bad",
		TableHeatmap:   "bucket=bad&n=99&status=bad",
		TableRevenue:   "status=bad&weekdays=9&bucket=bad&hour_from=99",
		TableOccupancy: "n=99&status=bad&group=bad",
	} {
		f := mustParse(t, tbl, q)
		if tbl != TablePeaks && f.N != 5 {
			t.Errorf("%s: N = %d", tbl, f.N)
		}
		if f.Statuses != nil && tbl != TableReservations {
			t.Errorf("%s: statuses parsed", tbl)
		}
	}
}

func TestCheckBucket(t *testing.T) {
	cases := []struct {
		g    Granularity
		days int
		ok   bool
	}{
		{Gran5m, 7, true}, {Gran5m, 8, false},
		{Gran1h, 92, true}, {Gran1h, 93, false},
		{Gran1d, 366, true}, {Gran1w, 366, true},
	}
	for _, c := range cases {
		err := CheckBucket(c.g, c.days)
		if c.ok && err != nil {
			t.Errorf("CheckBucket(%s,%d) = %v", c.g, c.days, err)
		}
		if !c.ok {
			if got := rangeReason(t, err); got != "bucket_too_fine" {
				t.Errorf("CheckBucket(%s,%d) reason = %q", c.g, c.days, got)
			}
		}
	}
	// ParseFilters runs it last, after every pattern check.
	r := testRange(t, "2026-10-01", "2026-11-24") // 55 days
	q := url.Values{"bucket": {"5m"}, "weekdays": {"9"}}
	_, err := ParseFilters(TableOccupancy, q, r)
	if got := fieldErr(t, err).Field; got != "weekdays" {
		t.Errorf("pattern check must win, got %q", got)
	}
	_, err = ParseFilters(TableOccupancy, url.Values{"bucket": {"5m"}}, r)
	if got := rangeReason(t, err); got != "bucket_too_fine" {
		t.Errorf("reason = %q", got)
	}
}

func TestFilters_CanonicalAndFileStem(t *testing.T) {
	r := testRange(t, "2026-11-23", "2026-11-24")
	a := mustParse(t, TableHeatmap, "weekdays=2,1&hour_from=8&hour_to=18")
	b := mustParse(t, TableHeatmap, "hour_to=18&hour_from=8&weekdays=1,2")
	if got := a.Canonical(TableHeatmap); got != "hour_from=8&hour_to=18&weekdays=1,2" {
		t.Errorf("Canonical = %q", got)
	}
	if a.Canonical(TableHeatmap) != b.Canonical(TableHeatmap) || a.FileStem(TableHeatmap, r) != b.FileStem(TableHeatmap, r) {
		t.Error("query order changed canonical or stem")
	}
	if !regexp.MustCompile(`^mypark-heatmap-2026-11-23-2026-11-24-f[0-9a-f]{8}$`).MatchString(a.FileStem(TableHeatmap, r)) {
		t.Errorf("stem = %q", a.FileStem(TableHeatmap, r))
	}
	plain := "mypark-heatmap-2026-11-23-2026-11-24"
	if got := noFilters().FileStem(TableHeatmap, r); got != plain {
		t.Errorf("no filter stem = %q", got)
	}
	if got := mustParse(t, TablePeaks, "n=5").FileStem(TablePeaks, r); got != "mypark-peaks-2026-11-23-2026-11-24" {
		t.Errorf("peaks n=5 stem = %q", got)
	}
	if got := mustParse(t, TablePeaks, "n=10").FileStem(TablePeaks, r); got == "mypark-peaks-2026-11-23-2026-11-24" {
		t.Errorf("peaks n=10 stem not suffixed: %q", got)
	}
	if got := mustParse(t, TableReservations, "group=day").FileStem(TableReservations, r); got != "mypark-reservations-2026-11-23-2026-11-24" {
		t.Errorf("reservations group=day stem = %q", got)
	}
	if got := mustParse(t, TableReservations, "group=week").FileStem(TableReservations, r); got == "mypark-reservations-2026-11-23-2026-11-24" {
		t.Errorf("reservations group=week stem not suffixed: %q", got)
	}
}

func TestFilters_Audit(t *testing.T) {
	h := mustParse(t, TableHeatmap, "weekdays=3,1&hour_from=8&hour_to=18")
	want := map[string]any{"weekdays": []int{1, 3}, "hour_from": 8, "hour_to": 18}
	if got := h.Audit(TableHeatmap); !reflect.DeepEqual(got, want) {
		t.Errorf("heatmap audit = %#v", got)
	}
	rs := mustParse(t, TableReservations, "status=completed&group=week")
	want = map[string]any{"status": []string{"completed"}, "group": "week"}
	if got := rs.Audit(TableReservations); !reflect.DeepEqual(got, want) {
		t.Errorf("reservations audit = %#v", got)
	}
	if got := mustParse(t, TableReservations, "group=day").Audit(TableReservations); len(got) != 0 {
		t.Errorf("group=day audit = %#v", got)
	}
	pk := mustParse(t, TablePeaks, "n=10&weekdays=7")
	want = map[string]any{"n": 10, "weekdays": []int{7}}
	if got := pk.Audit(TablePeaks); !reflect.DeepEqual(got, want) {
		t.Errorf("peaks audit = %#v", got)
	}
	oc := mustParse(t, TableOccupancy, "bucket=1d")
	if got := oc.Audit(TableOccupancy); !reflect.DeepEqual(got, map[string]any{"bucket": "1d"}) {
		t.Errorf("occupancy audit = %#v", got)
	}
	if got := noFilters().Granularity(testRange(t, "2026-11-23", "2026-11-23")); got != Gran5m {
		t.Errorf("auto granularity = %s", got)
	}
}

// peaksN is the no-filter set with a peaks size.
func peaksN(n int) Filters {
	f := noFilters()
	f.N = n
	return f
}
