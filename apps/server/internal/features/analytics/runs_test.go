package analytics

import (
	"testing"
	"time"
)

func TestCountFullRuns(t *testing.T) {
	at := func(hm string) time.Time { return utc("2026-11-26T" + hm + ":00Z") }
	cases := []struct {
		name string
		in   []time.Time
		want int
	}{
		{"empty", nil, 0},
		{"single", []time.Time{at("10:00")}, 1},
		{"one run", []time.Time{at("10:00"), at("10:05"), at("10:10")}, 1},
		{"missing bucket splits", []time.Time{at("10:00"), at("10:05"), at("10:15")}, 2},
		{"far apart", []time.Time{at("10:00"), at("11:00")}, 2},
		{"duplicate instant is a gap", []time.Time{at("10:00"), at("10:00")}, 2},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			if got := CountFullRuns(c.in); got != c.want {
				t.Errorf("CountFullRuns = %d, want %d", got, c.want)
			}
		})
	}
}
