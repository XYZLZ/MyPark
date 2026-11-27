// Package seedhistory generates and writes the synthetic analytics history
// (M4-26, design section 12). Generate is pure: the randomness comes from a
// seeded PCG and no clock or database is involved.
package seedhistory

import "time"

// knot is one point of a daily occupancy curve: the local hour of day and the
// fraction of the capacity that is occupied then.
type knot struct{ hour, frac float64 }

// The curves are piecewise linear (A20). Weekdays sit near 15% at night,
// peak near 90% from 10:00 to 14:00 and fall to about 20% by 19:00.
// Weekends peak near 40%.
var (
	weekdayCurve = []knot{{0, 0.15}, {6, 0.15}, {10, 0.90}, {14, 0.90}, {19, 0.20}, {24, 0.15}}
	weekendCurve = []knot{{0, 0.12}, {7, 0.12}, {10, 0.40}, {14, 0.40}, {19, 0.18}, {24, 0.12}}
)

// TargetOccupancy is the A20 curve at the given instant, as a fraction of the
// capacity and without noise. The day and hour are read in loc.
func TargetOccupancy(at time.Time, loc *time.Location) float64 {
	local := at.In(loc)
	hour := float64(local.Hour()) + float64(local.Minute())/60 + float64(local.Second())/3600
	knots := weekdayCurve
	if isWeekend(local) {
		knots = weekendCurve
	}
	for i := 1; i < len(knots); i++ {
		if hour <= knots[i].hour {
			a, b := knots[i-1], knots[i]
			return a.frac + (b.frac-a.frac)*(hour-a.hour)/(b.hour-a.hour)
		}
	}
	return knots[len(knots)-1].frac
}

func isWeekend(t time.Time) bool {
	d := t.Weekday()
	return d == time.Saturday || d == time.Sunday
}
