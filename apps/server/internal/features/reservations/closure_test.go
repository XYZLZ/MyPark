package reservations

import (
	"testing"
	"time"
)

func TestClosureRefundable(t *testing.T) {
	cases := []struct {
		name string
		row  ApplyRow
		want bool
	}{
		{"closure-cancelled unpaid", ApplyRow{Status: StatusCancelled, CancelledBy: "system"}, true},
		{"closure-cancelled paid", ApplyRow{Status: StatusCancelled, CancelledBy: "system", RefundReason: "facility_closed"}, true},
		{"physically full", ApplyRow{Status: StatusCancelled, CancelledBy: "system", RefundReason: "facility_unavailable"}, false},
		{"driver cancel", ApplyRow{Status: StatusCancelled, CancelledBy: "driver"}, false},
		{"admin cancel", ApplyRow{Status: StatusCancelled, CancelledBy: "admin"}, false},
		{"expired", ApplyRow{Status: StatusExpiredUnpaid}, false},
	}
	for _, tc := range cases {
		if got := closureRefundable(tc.row); got != tc.want {
			t.Errorf("%s: closureRefundable = %t, want %t", tc.name, got, tc.want)
		}
	}
}

func TestSpan(t *testing.T) {
	at := func(h int) time.Time { return time.Date(2026, 12, 1, h, 0, 0, 0, time.UTC) }
	rows := []ApplyRow{
		{Window: Window{Start: at(10), End: at(11)}},
		{Window: Window{Start: at(8), End: at(9)}},
		{Window: Window{Start: at(12), End: at(14)}},
	}
	if got, want := span(rows), (Window{Start: at(8), End: at(14)}); got != want {
		t.Errorf("span = %v, want %v", got, want)
	}
}
