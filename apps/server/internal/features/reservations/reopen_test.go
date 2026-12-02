package reservations

import (
	"testing"
	"time"
)

// D3: the window starts on the current 5-minute slot and ends on the first
// boundary at or after now + minutes.
func TestReopenWindow_Aligned(t *testing.T) {
	at := func(h, m, s int) time.Time { return time.Date(2026, 12, 1, h, m, s, 0, time.UTC) }
	for _, tc := range []struct {
		name         string
		now          time.Time
		minutes      int
		start, until time.Time
	}{
		{"mid slot", at(10, 31, 20), 15, at(10, 30, 0), at(10, 50, 0)},
		{"aligned now", at(10, 30, 0), 15, at(10, 30, 0), at(10, 45, 0)},
		{"just before a boundary", at(10, 44, 59), 5, at(10, 40, 0), at(10, 50, 0)},
		{"zone is irrelevant", at(10, 31, 20).In(lotZone), 30, at(10, 30, 0), at(11, 5, 0)},
	} {
		t.Run(tc.name, func(t *testing.T) {
			w := ReopenWindow(tc.now, tc.minutes)
			if !w.Start.Equal(tc.start) || !w.End.Equal(tc.until) {
				t.Errorf("ReopenWindow(%v, %d) = [%v, %v), want [%v, %v)", tc.now, tc.minutes, w.Start, w.End, tc.start, tc.until)
			}
			if !w.Contains(tc.now) {
				t.Errorf("the window %v does not contain now %v", w, tc.now)
			}
		})
	}
}

func TestLotClock_IsLotTimeToTheMinute(t *testing.T) {
	if got := lotClock(time.Date(2026, 12, 1, 14, 45, 0, 0, time.UTC)); got != "10:45" {
		t.Errorf("lotClock = %q, want 10:45", got)
	}
}
