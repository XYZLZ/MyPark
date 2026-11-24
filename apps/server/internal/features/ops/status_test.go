package ops_test

import (
	"testing"
	"time"

	"github.com/XYZLZ/MyPark/apps/server/internal/features/ops"
)

func TestHealth(t *testing.T) {
	now := time.Date(2026, 11, 24, 10, 0, 0, 0, time.UTC)
	ago := func(d time.Duration) *time.Time { seen := now.Add(-d); return &seen }
	cases := []struct {
		name  string
		seen  *time.Time
		fresh time.Duration
		want  string
	}{
		{"never seen", nil, ops.WorkerFreshFor, ops.HealthUnknown},
		{"worker 44s", ago(44 * time.Second), ops.WorkerFreshFor, ops.HealthOK},
		{"worker 46s", ago(46 * time.Second), ops.WorkerFreshFor, ops.HealthDown},
		{"simulator 59s", ago(59 * time.Second), ops.SimulatorFreshFor, ops.HealthOK},
		{"simulator 61s", ago(61 * time.Second), ops.SimulatorFreshFor, ops.HealthDown},
	}
	for _, c := range cases {
		got := ops.Health(c.seen, now, c.fresh)
		if got.Status != c.want {
			t.Errorf("%s: status = %s, want %s", c.name, got.Status, c.want)
		}
		if (c.seen == nil) != (got.LastSeen == nil) {
			t.Errorf("%s: last_seen_at = %v for input %v", c.name, got.LastSeen, c.seen)
		}
	}
}
