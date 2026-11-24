package reservations

import (
	"slices"
	"time"
)

// TimelineEvent is one step of a reservation's story.
type TimelineEvent struct {
	At    time.Time `json:"at"`
	Kind  string    `json:"kind"`
	Actor *string   `json:"actor"`
}

// Timeline kinds, in the order the contract lists them: events at the same
// instant sort by it.
var timelineKinds = []string{
	"created", "payment_attempt", "payment_succeeded", "payment_failed", "confirmed", "checked_in",
	"completed", "cancelled", "expired_unpaid", "expired_no_show", "refund_queued", "refund_succeeded",
	"refund_failed", "stay_entered", "stay_exited",
}

// BuildTimeline rebuilds the story of a reservation, oldest first, with one
// event per timestamp that it, its fee payments, its refunds and its stay
// carry. Who cancelled comes from cancelled_by, which records an admin cancel
// the same way the audit row does.
func BuildTimeline(r AdminReservationDetailRow) []TimelineEvent {
	out := []TimelineEvent{}
	add := func(at *time.Time, kind, actor string) {
		if at == nil {
			return
		}
		e := TimelineEvent{At: at.UTC(), Kind: kind}
		if actor != "" {
			e.Actor = &actor
		}
		out = append(out, e)
	}
	created := r.CreatedAt
	add(&created, "created", "driver")
	for _, p := range r.Payments {
		at := p.CreatedAt
		add(&at, "payment_attempt", "driver")
		add(p.SucceededAt, "payment_succeeded", "system")
		add(p.FailedAt, "payment_failed", "system")
	}
	add(r.ConfirmedAt, "confirmed", "system")
	add(r.CheckedInAt, "checked_in", "device")
	add(r.CompletedAt, "completed", "device")
	cancelledBy := ""
	if r.CancelledBy != nil {
		cancelledBy = *r.CancelledBy
	}
	add(r.CancelledAt, "cancelled", cancelledBy)
	switch r.Status {
	case StatusExpiredUnpaid:
		add(r.ExpiredAt, "expired_unpaid", "system")
	case StatusExpiredNoShow:
		add(r.ExpiredAt, "expired_no_show", "system")
	}
	for _, f := range r.Refunds {
		at, actor := f.CreatedAt, "system"
		if f.Reason == "admin_override" {
			actor = "admin"
		}
		add(&at, "refund_queued", actor)
		add(f.SucceededAt, "refund_succeeded", "system")
		add(f.FailedAt, "refund_failed", "system")
	}
	add(r.StayEnteredAt, "stay_entered", "device")
	add(r.StayExitedAt, "stay_exited", "device")

	slices.SortStableFunc(out, func(a, b TimelineEvent) int {
		if c := a.At.Compare(b.At); c != 0 {
			return c
		}
		return slices.Index(timelineKinds, a.Kind) - slices.Index(timelineKinds, b.Kind)
	})
	return out
}
