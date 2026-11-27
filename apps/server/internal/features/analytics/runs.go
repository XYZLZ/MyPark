package analytics

import "time"

// snapshotStep is the gap between two consecutive availability snapshots.
const snapshotStep = 5 * time.Minute

// CountFullRuns counts the maximal runs of zero-availability snapshots in
// which each snapshot is exactly one step after the previous one (A6). The
// input is sorted ascending; a missing bucket ends a run.
func CountFullRuns(zeroAvailableAt []time.Time) int {
	runs := 0
	for i, t := range zeroAvailableAt {
		if i == 0 || t.Sub(zeroAvailableAt[i-1]) != snapshotStep {
			runs++
		}
	}
	return runs
}
