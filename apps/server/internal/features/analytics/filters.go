package analytics

import (
	"crypto/sha256"
	"encoding/hex"
	"net/url"
	"slices"
	"strconv"
	"strings"

	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/keyset"
)

// The bounds of the hour window parameters; hour_from is [0, 23], hour_to is
// [1, 24] and the window is half-open (D3, D5).
const (
	HourFromMin = 0
	HourFromMax = 23
	HourToMin   = 1
	HourToMax   = 24
)

// The allowed values of the enum-like filters, in contract order (one source;
// the OpenAPI parity test compares them to the published patterns).
var (
	bucketValues         = []string{string(Gran5m), string(Gran1h), string(Gran1d), string(Gran1w)}
	weekdayValues        = []string{"1", "2", "3", "4", "5", "6", "7"}
	statusValues         = []string{"pending_payment", "confirmed", "checked_in", "completed", "cancelled", "expired_unpaid", "expired_no_show"}
	refundReasonValues   = []string{"cancelled_before_arrival", "none_after_arrival", "facility_unavailable", "facility_closed", "admin_override"}
	reservationGroupVals = []string{"day", "week", "month"}
	revenueGroupVals     = []string{"none", "day", "week", "month"}
	sourceValues         = []string{"reservation", "ticket", "desk_ticket"}
	methodValues         = []string{"gateway_sim", "cash"}
)

// AllowedValues returns the enum values by parameter, for the OpenAPI parity
// test. The slices are copies.
func AllowedValues() map[string][]string {
	return map[string][]string{
		"bucket":             slices.Clone(bucketValues),
		"weekdays":           slices.Clone(weekdayValues),
		"status":             slices.Clone(statusValues),
		"refund_reason":      slices.Clone(refundReasonValues),
		"reservations.group": slices.Clone(reservationGroupVals),
		"revenue.group":      slices.Clone(revenueGroupVals),
		"source":             slices.Clone(sourceValues),
		"method":             slices.Clone(methodValues),
	}
}

// Filters is the parsed, normalized filter set of one analytics request.
// Parameters the request's table does not accept keep their zero value.
type Filters struct {
	Bucket           Granularity // "" = automatic (A3)
	Weekdays         []int       // sorted, unique ISO days; nil = every day
	HourFrom, HourTo int         // [from, to); 0 and 24 when unset
	N                int         // peaks only; 5 when unset
	Statuses         []string    // nil = every status
	RefundReasons    []string    // nil = no reason filter
	Group            string      // "" = legacy shape; reservations day|week|month, revenue day|week|month
	Sources, Methods []string    // nil = no filter
}

// noFilters is the value of a request without filters.
func noFilters() Filters { return Filters{HourTo: HourToMax, N: defaultPeaksN} }

// accepts reports whether table t reads parameter p (D3: the others are ignored).
func accepts(t Table, p string) bool {
	switch p {
	case "n":
		return t == TablePeaks
	case "bucket":
		return t == TableOccupancy
	case "weekdays":
		return t == TableOccupancy || t == TableHeatmap || t == TablePeaks
	case "hour_from", "hour_to":
		return t == TableOccupancy || t == TableHeatmap
	case "status", "refund_reason":
		return t == TableReservations
	case "group":
		return t == TableReservations || t == TableRevenue
	case "source", "method":
		return t == TableRevenue
	}
	return false
}

// ParseFilters reads the filter parameters table t accepts, in the fixed order
// of D3, then checks the bucket against the range (D4). Every failure is a 422.
func ParseFilters(t Table, q url.Values, r Range) (Filters, error) {
	f := noFilters()
	var err error
	if accepts(t, "n") {
		if f.N, err = ParsePeaksN(q.Get("n")); err != nil {
			return Filters{}, err
		}
	}
	if accepts(t, "bucket") {
		if f.Bucket, err = parseBucket(q.Get("bucket")); err != nil {
			return Filters{}, err
		}
	}
	if accepts(t, "weekdays") {
		if f.Weekdays, err = parseWeekdays(q.Get("weekdays")); err != nil {
			return Filters{}, err
		}
	}
	if accepts(t, "hour_from") {
		if f.HourFrom, err = parseHour("hour_from", q.Get("hour_from"), HourFromMin, HourFromMax, HourFromMin); err != nil {
			return Filters{}, err
		}
		if f.HourTo, err = parseHour("hour_to", q.Get("hour_to"), HourToMin, HourToMax, HourToMax); err != nil {
			return Filters{}, err
		}
		if f.HourFrom >= f.HourTo {
			return Filters{}, keyset.FieldError("hour_to", "after", "hour_from")
		}
	}
	if accepts(t, "status") {
		if f.Statuses, err = parseList("status", q.Get("status"), statusValues, true); err != nil {
			return Filters{}, err
		}
		if f.RefundReasons, err = parseList("refund_reason", q.Get("refund_reason"), refundReasonValues, false); err != nil {
			return Filters{}, err
		}
	}
	if accepts(t, "group") {
		if f.Group, err = parseGroup(t, q.Get("group")); err != nil {
			return Filters{}, err
		}
	}
	if accepts(t, "source") {
		if f.Sources, err = parseList("source", q.Get("source"), sourceValues, true); err != nil {
			return Filters{}, err
		}
		if f.Methods, err = parseList("method", q.Get("method"), methodValues, true); err != nil {
			return Filters{}, err
		}
	}
	if f.Bucket != "" {
		if err := CheckBucket(f.Bucket, r.Days); err != nil {
			return Filters{}, err
		}
	}
	return f, nil
}

func parseBucket(raw string) (Granularity, error) {
	if raw == "" {
		return "", nil
	}
	if !slices.Contains(bucketValues, raw) {
		return "", keyset.FieldError("bucket", "oneof", strings.Join(bucketValues, " "))
	}
	return Granularity(raw), nil
}

// splitList splits a comma-separated value and rejects unknown or empty items
// with the oneof rule. An empty value is no items.
func splitList(field, raw string, allowed []string) ([]string, error) {
	if raw == "" {
		return nil, nil
	}
	items := strings.Split(raw, ",")
	for _, it := range items {
		if !slices.Contains(allowed, it) {
			return nil, keyset.FieldError(field, "oneof", strings.Join(allowed, " "))
		}
	}
	return items, nil
}

// parseList returns the items sorted in contract order without duplicates. With
// fullIsAll a full set is no filter (nil); refund_reason keeps it (D2).
func parseList(field, raw string, allowed []string, fullIsAll bool) ([]string, error) {
	items, err := splitList(field, raw, allowed)
	if err != nil || items == nil {
		return nil, err
	}
	var out []string
	for _, a := range allowed {
		if slices.Contains(items, a) {
			out = append(out, a)
		}
	}
	if fullIsAll && len(out) == len(allowed) {
		return nil, nil
	}
	return out, nil
}

func parseWeekdays(raw string) ([]int, error) {
	items, err := parseList("weekdays", raw, weekdayValues, true)
	if err != nil || items == nil {
		return nil, err
	}
	out := make([]int, len(items))
	for i, it := range items {
		out[i], _ = strconv.Atoi(it) // validated by parseList
	}
	return out, nil
}

func parseHour(field, raw string, lo, hi, def int) (int, error) {
	if raw == "" {
		return def, nil
	}
	v, err := strconv.Atoi(raw)
	if err != nil {
		return 0, keyset.FieldError(field, "integer", "")
	}
	if v < lo {
		return 0, keyset.FieldError(field, "min", strconv.Itoa(lo))
	}
	if v > hi {
		return 0, keyset.FieldError(field, "max", strconv.Itoa(hi))
	}
	return v, nil
}

func parseGroup(t Table, raw string) (string, error) {
	if raw == "" {
		return "", nil
	}
	allowed := reservationGroupVals
	if t == TableRevenue {
		allowed = revenueGroupVals
	}
	if !slices.Contains(allowed, raw) {
		return "", keyset.FieldError("group", "oneof", strings.Join(allowed, " "))
	}
	if raw == "none" {
		return "", nil
	}
	return raw, nil
}

// CheckBucket is nil when bucket g is coarse enough for a range of days (D4):
// 5m up to 7 days, 1h up to 92, 1d and 1w always.
func CheckBucket(g Granularity, days int) error {
	switch {
	case g == Gran5m && days > 7, g == Gran1h && days > 92:
		return rangeInvalid("bucket_too_fine")
	}
	return nil
}

// Granularity is the explicit bucket, or the automatic resolution of the range.
func (f Filters) Granularity(r Range) Granularity {
	if f.Bucket != "" {
		return f.Bucket
	}
	return ResolutionFor(r.Days)
}

// counted is one parameter that counts as a filter (D10), already normalized.
type counted struct {
	key   string
	text  string // the query-string value
	audit any    // the audit value
}

// counting lists the parameters of table t that change the data (D10).
func (f Filters) counting(t Table) []counted {
	var out []counted
	add := func(key, text string, audit any) { out = append(out, counted{key, text, audit}) }
	if accepts(t, "n") && f.N != defaultPeaksN {
		add("n", strconv.Itoa(f.N), f.N)
	}
	if accepts(t, "bucket") && f.Bucket != "" {
		add("bucket", string(f.Bucket), string(f.Bucket))
	}
	if accepts(t, "weekdays") && len(f.Weekdays) > 0 {
		parts := make([]string, len(f.Weekdays))
		for i, d := range f.Weekdays {
			parts[i] = strconv.Itoa(d)
		}
		add("weekdays", strings.Join(parts, ","), slices.Clone(f.Weekdays))
	}
	if accepts(t, "hour_from") {
		if f.HourFrom != HourFromMin {
			add("hour_from", strconv.Itoa(f.HourFrom), f.HourFrom)
		}
		if f.HourTo != HourToMax {
			add("hour_to", strconv.Itoa(f.HourTo), f.HourTo)
		}
	}
	if len(f.Statuses) > 0 {
		add("status", strings.Join(f.Statuses, ","), slices.Clone(f.Statuses))
	}
	if len(f.RefundReasons) > 0 {
		add("refund_reason", strings.Join(f.RefundReasons, ","), slices.Clone(f.RefundReasons))
	}
	// Reservations group=day is the legacy per-day shape and does not count.
	if f.Group != "" && !(t == TableReservations && f.Group == "day") {
		add("group", f.Group, f.Group)
	}
	if len(f.Sources) > 0 {
		add("source", strings.Join(f.Sources, ","), slices.Clone(f.Sources))
	}
	if len(f.Methods) > 0 {
		add("method", strings.Join(f.Methods, ","), slices.Clone(f.Methods))
	}
	return out
}

// Narrowed reports whether any parameter counts as a filter for table t (D10).
func (f Filters) Narrowed(t Table) bool { return len(f.counting(t)) > 0 }

// Canonical is the normalized query string of the counting parameters, keys
// sorted: the same filters give the same string in any request order.
func (f Filters) Canonical(t Table) string {
	c := f.counting(t)
	slices.SortFunc(c, func(a, b counted) int { return strings.Compare(a.key, b.key) })
	parts := make([]string, len(c))
	for i, p := range c {
		parts[i] = p.key + "=" + p.text
	}
	return strings.Join(parts, "&")
}

// Audit is the `filters` object of the export audit row (D10): only the
// counting parameters, normalized; peaks always carries n.
func (f Filters) Audit(t Table) map[string]any {
	out := map[string]any{}
	for _, c := range f.counting(t) {
		out[c.key] = c.audit
	}
	if t == TablePeaks {
		out["n"] = f.N
	}
	return out
}

// FileStem is the CSV file name without extension: the range stem, plus
// "-f" and 8 hex of the canonical filters when any counts (D11).
func (f Filters) FileStem(t Table, r Range) string {
	stem := r.FileStem(string(t))
	if !f.Narrowed(t) {
		return stem
	}
	sum := sha256.Sum256([]byte(f.Canonical(t)))
	return stem + "-f" + hex.EncodeToString(sum[:])[:8]
}
