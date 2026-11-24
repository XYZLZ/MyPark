package lots

import (
	"regexp"
	"slices"

	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/validation"
	"github.com/XYZLZ/MyPark/apps/server/internal/transport/http/httpx"
)

// OpeningHours is the lot's opening hours. Weekly is display-only (M4-33): no
// booking or availability rule reads it. It is present only when AlwaysOpen
// is false.
type OpeningHours struct {
	AlwaysOpen bool    `json:"always_open"`
	Weekly     *Weekly `json:"weekly,omitempty"`
}

// Weekly maps a weekday key (mon..sun) to its hours.
type Weekly map[string]DayHours

// DayHours is a closed day, or an opening and a closing time (zero-padded
// "HH:MM") in the lot time zone.
type DayHours struct {
	Closed bool   `json:"closed,omitempty"`
	Open   string `json:"open,omitempty"`
	Close  string `json:"close,omitempty"`
}

// weekdays is the closed set of keys of Weekly, in display order.
var weekdays = []string{"mon", "tue", "wed", "thu", "fri", "sat", "sun"}

var (
	openPattern  = regexp.MustCompile(`^([01][0-9]|2[0-3]):[0-5][0-9]$`)
	closePattern = regexp.MustCompile(`^(([01][0-9]|2[0-3]):[0-5][0-9]|24:00)$`)
)

// ValidateOpeningHours checks h against the contract's openingHours rules and
// the pairing the update request enforces: a weekly schedule when always_open
// is false and none when it is true. A failure is 422 validation.failed with
// one field per problem, named opening_hours.weekly.<day>.<open|close>.
func ValidateOpeningHours(h OpeningHours) error {
	const base = "opening_hours.weekly"
	var errs []validation.FieldError
	add := func(field, rule, param string) {
		errs = append(errs, validation.FieldError{Field: field, Rule: rule, Param: param})
	}
	switch {
	case h.AlwaysOpen && h.Weekly != nil:
		add(base, "excluded_unless", "")
	case !h.AlwaysOpen && h.Weekly == nil:
		add(base, "required", "")
	case h.Weekly != nil:
		w := *h.Weekly
		for _, day := range weekdays {
			d, ok := w[day]
			if !ok {
				add(base+"."+day, "required", "")
				continue
			}
			errs = append(errs, validateDay(base+"."+day, d)...)
		}
		var unknown []string
		for key := range w {
			if !slices.Contains(weekdays, key) {
				unknown = append(unknown, key)
			}
		}
		slices.Sort(unknown)
		for _, key := range unknown {
			add(base+"."+key, "unknown_field", "")
		}
	}
	if len(errs) == 0 {
		return nil
	}
	return httpx.InvalidFields(errs...)
}

func validateDay(field string, d DayHours) []validation.FieldError {
	if d.Closed {
		if d.Open != "" || d.Close != "" {
			return []validation.FieldError{{Field: field, Rule: "oneof"}}
		}
		return nil
	}
	var errs []validation.FieldError
	check := func(name, value string, pattern *regexp.Regexp) bool {
		switch {
		case value == "":
			errs = append(errs, validation.FieldError{Field: field + "." + name, Rule: "required"})
		case !pattern.MatchString(value):
			errs = append(errs, validation.FieldError{Field: field + "." + name, Rule: "pattern"})
		default:
			return true
		}
		return false
	}
	openOK := check("open", d.Open, openPattern)
	closeOK := check("close", d.Close, closePattern)
	// Zero-padded HH:MM compares as text.
	if openOK && closeOK && d.Close <= d.Open {
		errs = append(errs, validation.FieldError{Field: field + ".close", Rule: "after", Param: "open"})
	}
	return errs
}
