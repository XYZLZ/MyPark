package tariffs_test

import (
	"testing"
	"time"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/apperr"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/errcodes"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/tariffs"
)

func day(d int, hm ...int) time.Time {
	h, m := 0, 0
	if len(hm) == 2 {
		h, m = hm[0], hm[1]
	}
	month := time.November
	if d > 30 {
		month, d = time.December, d-30
	}
	return time.Date(2026, month, d, h, m, 0, 0, time.UTC)
}

func TestVersionState(t *testing.T) {
	v1 := tariffs.VersionRef{ID: 1, EffectiveFrom: day(1)}
	v2 := tariffs.VersionRef{ID: 2, EffectiveFrom: day(31)} // Dec 1
	v3 := tariffs.VersionRef{ID: 3, EffectiveFrom: day(25)}
	now := day(26)

	all := []tariffs.VersionRef{v1, v2, v3}
	for _, tc := range []struct {
		v    tariffs.VersionRef
		want tariffs.State
	}{
		{v1, tariffs.StatePast},
		{v2, tariffs.StateSuperseded},
		{v3, tariffs.StateCurrent},
	} {
		if got := tariffs.VersionState(tc.v, all, now); got != tc.want {
			t.Errorf("with v3: v%d = %s, want %s", tc.v.ID, got, tc.want)
		}
	}

	two := []tariffs.VersionRef{v1, v2}
	for _, tc := range []struct {
		v    tariffs.VersionRef
		want tariffs.State
	}{
		{v1, tariffs.StateCurrent},
		{v2, tariffs.StateScheduled},
	} {
		if got := tariffs.VersionState(tc.v, two, now); got != tc.want {
			t.Errorf("without v3: v%d = %s, want %s", tc.v.ID, got, tc.want)
		}
	}

	// Once Dec 1 passes, the superseded v2 never comes into force: v3 stays current.
	if got := tariffs.VersionState(v2, all, day(32)); got != tariffs.StateSuperseded {
		t.Errorf("Dec 2: v2 = %s, want superseded", got)
	}
	if got := tariffs.VersionState(v3, all, day(32)); got != tariffs.StateCurrent {
		t.Errorf("Dec 2: v3 = %s, want current", got)
	}
	// Without v3, v2 takes over on Dec 1 and v1 becomes past.
	if got := tariffs.VersionState(v2, two, day(31)); got != tariffs.StateCurrent {
		t.Errorf("Dec 1 without v3: v2 = %s, want current", got)
	}
	if got := tariffs.VersionState(v1, two, day(31)); got != tariffs.StatePast {
		t.Errorf("Dec 1 without v3: v1 = %s, want past", got)
	}
	// A scheduled version that a later save scheduled after it does not supersede it.
	v4 := tariffs.VersionRef{ID: 4, EffectiveFrom: day(31, 12, 0)}
	if got := tariffs.VersionState(v2, []tariffs.VersionRef{v1, v2, v4}, now); got != tariffs.StateScheduled {
		t.Errorf("v2 before a later v4 = %s, want scheduled", got)
	}
}

func wantEffectiveInvalid(t *testing.T, err error, reason string) {
	t.Helper()
	ae, ok := err.(*apperr.Error)
	if !ok || ae.Kind != apperr.KindInvalid || ae.Code != errcodes.TariffEffectiveFromInvalid ||
		ae.Details["field"] != "effective_from" || ae.Details["reason"] != reason {
		t.Fatalf("err = %#v, want 422 tariff.effective_from_invalid reason %s", err, reason)
	}
}

func TestNormalizeEffectiveFrom(t *testing.T) {
	now := time.Date(2026, 11, 25, 10, 0, 42, 500, time.UTC)
	at := func(d time.Duration) *time.Time { v := now.Add(d); return &v }

	for name, tc := range map[string]struct {
		raw  *time.Time
		want time.Time
	}{
		"omitted is exactly now":       {nil, now},
		"30 s ago is now":              {at(-30 * time.Second), now},
		"60 s ago is now":              {at(-60 * time.Second), now},
		"later this minute is now":     {at(8 * time.Second), now},
		"next minute truncates":        {ptr(time.Date(2026, 11, 25, 10, 5, 42, 0, time.UTC)), time.Date(2026, 11, 25, 10, 5, 0, 0, time.UTC)},
		"30 days ahead":                {at(30 * 24 * time.Hour), now.Add(30 * 24 * time.Hour).Truncate(time.Minute)},
		"lot time zone input":          {ptr(time.Date(2026, 11, 25, 7, 5, 59, 0, time.FixedZone("AST", -4*3600))), time.Date(2026, 11, 25, 11, 5, 0, 0, time.UTC)},
	} {
		got, err := tariffs.NormalizeEffectiveFrom(tc.raw, now)
		if err != nil || !got.Equal(tc.want) {
			t.Errorf("%s: got %v, %v; want %v", name, got, err, tc.want)
		}
		if got.Before(now) {
			t.Errorf("%s: %v is before now %v: a new version must never reach the past", name, got, now)
		}
	}

	for name, tc := range map[string]struct {
		raw    *time.Time
		reason string
	}{
		"61 s ago":         {at(-61 * time.Second), "past"},
		"2 min ago":        {at(-2 * time.Minute), "past"},
		"30 days + 1 min":  {at(30*24*time.Hour + time.Minute), "too_far"},
		"30 days + 18 s":   {at(30*24*time.Hour + 18*time.Second), "too_far"},
		"a year from now":  {at(365 * 24 * time.Hour), "too_far"},
		"long in the past": {ptr(time.Date(2020, 1, 1, 0, 0, 0, 0, time.UTC)), "past"},
	} {
		_, err := tariffs.NormalizeEffectiveFrom(tc.raw, now)
		t.Run(name, func(t *testing.T) { wantEffectiveInvalid(t, err, tc.reason) })
	}
}

func ptr[T any](v T) *T { return &v }
