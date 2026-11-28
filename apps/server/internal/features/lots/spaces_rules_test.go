package lots

import (
	"testing"
	"time"
)

func TestRetireCap(t *testing.T) {
	t0 := time.Date(2026, 11, 21, 10, 0, 0, 0, time.UTC)
	t1 := t0.Add(5 * time.Minute)
	for _, tt := range []struct {
		name               string
		pct, capacity, oos int
		wasOOS             bool
		loads              []SlotLoad
		wantCap            int
		wantBlocked        bool
		wantFirst          SlotLoad
	}{
		{"over the lowered cap", 30, 280, 0, false, []SlotLoad{{t0, 84}}, 83, true, SlotLoad{t0, 84}},
		{"first over is reported", 30, 280, 0, false, []SlotLoad{{t0, 83}, {t1, 84}}, 83, true, SlotLoad{t1, 84}},
		{"at the lowered cap", 30, 280, 0, false, []SlotLoad{{t0, 83}}, 83, false, SlotLoad{}},
		{"no load", 30, 280, 0, false, nil, 83, false, SlotLoad{}},
		{"out of service keeps the cap", 30, 280, 3, true, []SlotLoad{{t0, 84}}, 83, false, SlotLoad{}},
		{"in-service retire with others out", 30, 280, 3, false, []SlotLoad{{t0, 83}}, 82, true, SlotLoad{t0, 83}},
		{"cap unchanged by rounding", 30, 279, 0, false, []SlotLoad{{t0, 84}}, 83, false, SlotLoad{}},
		{"no policy", 0, 280, 0, false, []SlotLoad{{t0, 84}}, 0, false, SlotLoad{}},
	} {
		t.Run(tt.name, func(t *testing.T) {
			first, newCap, blocked := RetireCap(tt.pct, tt.capacity, tt.oos, tt.wasOOS, tt.loads)
			if newCap != tt.wantCap || blocked != tt.wantBlocked || first != tt.wantFirst {
				t.Errorf("RetireCap = (%v, %d, %v), want (%v, %d, %v)", first, newCap, blocked, tt.wantFirst, tt.wantCap, tt.wantBlocked)
			}
		})
	}
}
