package tariffs

import (
	"time"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/apperr"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/errcodes"
)

// The in-force rule of tariff and policy versions (plan C2, U1): the version
// in force at an instant is the most recently SAVED one (highest id) whose
// effective_from is at or before that instant. A version scheduled for later
// is therefore superseded by any later save whose effective_from is at or
// before it. The past never changes: a new version's effective_from is never
// earlier than the instant it was saved (NormalizeEffectiveFrom), so it never
// qualifies for an instant before its save. GetTariffVersionAt and
// GetPolicyVersionAt implement the same rule in SQL.

// State is where a version stands at now (the list's computed state).
type State string

// Version states.
const (
	StateCurrent    State = "current"    // in force now
	StateScheduled  State = "scheduled"  // takes over later
	StateSuperseded State = "superseded" // replaced before it took effect
	StatePast       State = "past"       // was in force, then replaced
)

// VersionRef is the part of a version the in-force rule reads.
type VersionRef struct {
	ID            int64
	EffectiveFrom time.Time
}

// InForce returns the version the C2 rule picks at t among all, and false
// when none is effective yet.
func InForce(all []VersionRef, t time.Time) (VersionRef, bool) {
	var best VersionRef
	found := false
	for _, w := range all {
		if !w.EffectiveFrom.After(t) && (!found || w.ID > best.ID) {
			best, found = w, true
		}
	}
	return best, found
}

// VersionState computes v's state at now from every version of its lot.
func VersionState(v VersionRef, all []VersionRef, now time.Time) State {
	for _, w := range all {
		if w.ID > v.ID && !w.EffectiveFrom.After(v.EffectiveFrom) {
			return StateSuperseded
		}
	}
	if cur, ok := InForce(all, now); ok && cur.ID == v.ID {
		return StateCurrent
	}
	if v.EffectiveFrom.After(now) {
		return StateScheduled
	}
	return StatePast
}

// Bounds of a requested effective_from (plan C3).
const (
	// EffectiveFromGrace is how far in the past a value still counts as now:
	// the form sends the current minute and the request lands a little later.
	EffectiveFromGrace = 60 * time.Second
	// MaxScheduleAhead is the furthest a version can be scheduled.
	MaxScheduleAhead = 30 * 24 * time.Hour
)

// NormalizeEffectiveFrom turns the optional requested start into the stored
// one (plan C3). Omitted is exactly now. A value at most EffectiveFromGrace
// old is now; an older one is past. A later value is truncated to the minute,
// and one that truncates to now or earlier (later in the current minute) is
// now, so a stored start is never before now. Beyond MaxScheduleAhead is
// too_far. The caller passes now at the database precision.
func NormalizeEffectiveFrom(raw *time.Time, now time.Time) (time.Time, error) {
	if raw == nil {
		return now, nil
	}
	if raw.Before(now.Add(-EffectiveFromGrace)) {
		return time.Time{}, EffectiveFromInvalid("past")
	}
	t := raw.Truncate(time.Minute)
	if !t.After(now) {
		return now, nil
	}
	if t.After(now.Add(MaxScheduleAhead)) {
		return time.Time{}, EffectiveFromInvalid("too_far")
	}
	return t, nil
}

// EffectiveFromInvalid is the 422 of a refused effective_from: reason past,
// too_far or taken (both forms share the code, plan C3).
func EffectiveFromInvalid(reason string) error {
	return apperr.Invalid(errcodes.TariffEffectiveFromInvalid).
		WithDetails(map[string]any{"field": "effective_from", "reason": reason})
}
