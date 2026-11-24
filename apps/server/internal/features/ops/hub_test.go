package ops_test

import (
	"fmt"
	"testing"

	"github.com/google/uuid"

	"github.com/XYZLZ/MyPark/apps/server/internal/features/ops"
)

func TestAdminHub_CoalescesAlerts(t *testing.T) {
	h := ops.NewAdminHub()
	defer h.Close()
	sub, unsubscribe := h.Subscribe(3)
	defer unsubscribe()
	other, unsubscribeOther := h.Subscribe(4)
	defer unsubscribeOther()

	for range 5 {
		h.AlertChanged(3, uuid.New())
	}
	select {
	case <-sub.Alerts():
	default:
		t.Fatal("no alert signal after 5 changes")
	}
	select {
	case <-sub.Alerts():
		t.Fatal("a second signal: 5 changes before a read must coalesce into one")
	default:
	}
	select {
	case <-other.Alerts():
		t.Fatal("another lot's subscriber got the signal")
	default:
	}
}

func TestAdminHub_ReservationsDropOldest(t *testing.T) {
	h := ops.NewAdminHub()
	defer h.Close()
	sub, unsubscribe := h.Subscribe(3)
	defer unsubscribe()

	ids := make([]uuid.UUID, ops.ReservationQueueCap+1)
	for i := range ids {
		ids[i] = uuid.New()
		h.ReservationChanged(3, ids[i], fmt.Sprint("s", i))
	}
	h.ReservationChanged(4, uuid.New(), "confirmed") // another lot
	for i := 1; i < len(ids); i++ {
		ev := <-sub.Reservations()
		if ev.ID != ids[i] || ev.Status != fmt.Sprint("s", i) {
			t.Fatalf("event %d = %+v, want %s s%d (the oldest dropped)", i, ev, ids[i], i)
		}
	}
	select {
	case ev := <-sub.Reservations():
		t.Fatalf("extra event %+v", ev)
	default:
	}
}

func TestAdminHub_UnsubscribeAndClose(t *testing.T) {
	h := ops.NewAdminHub()
	sub, unsubscribe := h.Subscribe(3)
	unsubscribe()
	unsubscribe() // idempotent
	if _, ok := <-sub.Alerts(); ok {
		t.Fatal("alerts open after unsubscribe")
	}
	h.AlertChanged(3, uuid.New()) // no subscriber: no panic

	live, unsubscribeLive := h.Subscribe(3)
	h.Close()
	h.Close()
	unsubscribeLive() // after Close: no panic
	if _, ok := <-live.Reservations(); ok {
		t.Fatal("reservations open after Close")
	}
	if _, ok := <-live.Alerts(); ok {
		t.Fatal("alerts open after Close")
	}
	// Changes after Close and a subscribe after Close are safe.
	h.AlertChanged(3, uuid.New())
	h.ReservationChanged(3, uuid.New(), "confirmed")
	late, _ := h.Subscribe(3)
	if _, ok := <-late.Alerts(); ok {
		t.Fatal("a subscriber after Close is open")
	}
}

func TestAdminHub_ResyncSignalsAlerts(t *testing.T) {
	h := ops.NewAdminHub()
	defer h.Close()
	a, ua := h.Subscribe(3)
	defer ua()
	b, ub := h.Subscribe(4)
	defer ub()
	h.Resync()
	for name, s := range map[string]*ops.AdminSub{"a": a, "b": b} {
		select {
		case <-s.Alerts():
		default:
			t.Errorf("subscriber %s got no alert signal on resync", name)
		}
	}
}

func TestUserStreamCaps(t *testing.T) {
	c := ops.NewUserStreamCaps(3, 4)
	var releases []func()
	for range 3 {
		r, ok := c.Acquire(1)
		if !ok {
			t.Fatal("user 1 refused under its cap")
		}
		releases = append(releases, r)
	}
	if _, ok := c.Acquire(1); ok {
		t.Fatal("user 1 got a 4th stream")
	}
	r, ok := c.Acquire(2)
	if !ok {
		t.Fatal("user 2 refused under the total cap")
	}
	if _, ok := c.Acquire(3); ok {
		t.Fatal("user 3 got a stream over the total cap")
	}
	r()
	r() // idempotent
	if _, ok := c.Acquire(3); !ok {
		t.Fatal("user 3 refused after a release")
	}
	releases[0]()
	if _, ok := c.Acquire(1); !ok {
		t.Fatal("user 1 refused after its release")
	}
}
