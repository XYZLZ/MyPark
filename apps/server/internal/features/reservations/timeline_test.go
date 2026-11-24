package reservations

import (
	"testing"
	"time"
)

func tp(t time.Time) *time.Time { return &t }

func sp(s string) *string { return &s }

func kinds(es []TimelineEvent) []string {
	out := make([]string, len(es))
	for i, e := range es {
		out[i] = e.Kind
	}
	return out
}

func equalStrings(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

func TestBuildTimeline(t *testing.T) {
	base := time.Date(2026, 12, 1, 14, 0, 0, 0, time.UTC)
	at := func(min int) time.Time { return base.Add(time.Duration(min) * time.Minute) }

	t.Run("completed stay with payment and stay in order", func(t *testing.T) {
		row := AdminReservationDetailRow{
			AdminReservation: AdminReservation{Status: StatusCompleted, CreatedAt: at(0), CheckedInAt: tp(at(30))},
			ConfirmedAt:      tp(at(2)), CompletedAt: tp(at(90)),
			Payments:      []AdminPayment{{CreatedAt: at(1), SucceededAt: tp(at(2))}},
			StayEnteredAt: tp(at(30)), StayExitedAt: tp(at(90)),
		}
		got := kinds(BuildTimeline(row))
		want := []string{
			"created", "payment_attempt", "payment_succeeded", "confirmed", // 0, 1, 2, 2
			"checked_in", "stay_entered", // both at 30: schema order
			"completed", "stay_exited", // both at 90
		}
		if !equalStrings(got, want) {
			t.Errorf("kinds = %v, want %v", got, want)
		}
	})

	t.Run("cancelled by an admin carries the actor and the refund", func(t *testing.T) {
		row := AdminReservationDetailRow{
			AdminReservation: AdminReservation{Status: StatusCancelled, CreatedAt: at(0), CancelledBy: sp("admin")},
			ConfirmedAt:      tp(at(2)), CancelledAt: tp(at(10)),
			Payments: []AdminPayment{{CreatedAt: at(1), SucceededAt: tp(at(2))}},
			Refunds:  []AdminRefund{{Reason: "admin_override", CreatedAt: at(10), SucceededAt: tp(at(11))}},
		}
		got := BuildTimeline(row)
		var cancelled, queued *TimelineEvent
		for i := range got {
			switch got[i].Kind {
			case "cancelled":
				cancelled = &got[i]
			case "refund_queued":
				queued = &got[i]
			}
		}
		if cancelled == nil || cancelled.Actor == nil || *cancelled.Actor != "admin" {
			t.Errorf("cancelled = %+v, want actor admin", cancelled)
		}
		if queued == nil || queued.Actor == nil || *queued.Actor != "admin" {
			t.Errorf("refund_queued = %+v, want actor admin", queued)
		}
		want := []string{"created", "payment_attempt", "payment_succeeded", "confirmed", "cancelled", "refund_queued", "refund_succeeded"}
		if k := kinds(got); !equalStrings(k, want) {
			t.Errorf("kinds = %v, want %v", k, want)
		}
	})

	t.Run("expired and failed attempts", func(t *testing.T) {
		row := AdminReservationDetailRow{
			AdminReservation: AdminReservation{Status: StatusExpiredUnpaid, CreatedAt: at(0)},
			ExpiredAt:        tp(at(15)),
			Payments:         []AdminPayment{{CreatedAt: at(1), FailedAt: tp(at(1))}},
		}
		want := []string{"created", "payment_attempt", "payment_failed", "expired_unpaid"}
		if k := kinds(BuildTimeline(row)); !equalStrings(k, want) {
			t.Errorf("kinds = %v, want %v", k, want)
		}
	})

	t.Run("a bare reservation has its creation", func(t *testing.T) {
		got := BuildTimeline(AdminReservationDetailRow{AdminReservation: AdminReservation{CreatedAt: at(0)}})
		if len(got) != 1 || got[0].Kind != "created" || got[0].Actor == nil || *got[0].Actor != "driver" {
			t.Errorf("timeline = %+v", got)
		}
	})
}
