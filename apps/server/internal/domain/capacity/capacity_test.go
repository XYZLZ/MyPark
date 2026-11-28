package capacity

import "testing"

func TestCap(t *testing.T) {
	for _, tt := range []struct{ pct, effective, want int }{
		{30, 280, 84},
		{30, 279, 83},
		{30, 277, 83},
		{30, 3, 0},
		{100, 7, 7},
		{0, 280, 0},
		{-5, 280, 0},
		{30, 0, 0},
		{30, -1, 0},
	} {
		if got := Cap(tt.pct, tt.effective); got != tt.want {
			t.Errorf("Cap(%d, %d) = %d, want %d", tt.pct, tt.effective, got, tt.want)
		}
	}
}
