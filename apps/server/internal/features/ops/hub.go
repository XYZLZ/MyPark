package ops

import (
	"sync"

	"github.com/google/uuid"
)

// ReservationQueueCap is the per-subscriber queue of reservation events. A
// subscriber that falls this far behind loses the oldest ones: the admin web
// refetches what it shows, so a lost event only delays a refresh.
const ReservationQueueCap = 64

// ReservationEvent is the payload of the `reservations` SSE event: the
// reservation whose status changed and its new status.
type ReservationEvent struct {
	ID     uuid.UUID `json:"id"`
	Status string    `json:"status"`
}

// AdminSub receives the admin changes of one lot. Both channels close when
// the subscriber leaves or the hub closes.
type AdminSub struct {
	alerts       chan struct{}
	reservations chan ReservationEvent
	closed       bool // guarded by AdminHub.mu
}

// Alerts signals that the lot's alerts changed. Signals coalesce: one unread
// signal stands for any number of changes, so the reader re-reads the count.
func (s *AdminSub) Alerts() <-chan struct{} { return s.alerts }

// Reservations yields the reservation status changes, oldest first.
func (s *AdminSub) Reservations() <-chan ReservationEvent { return s.reservations }

// signal leaves one alert signal unread. AdminHub.mu is held.
func (s *AdminSub) signal() {
	select {
	case s.alerts <- struct{}{}:
	default:
	}
}

func (s *AdminSub) close() {
	if !s.closed {
		s.closed = true
		close(s.alerts)
		close(s.reservations)
	}
}

// AdminHub fans the alert_changed and reservation_changed notifications out
// to the admin streams of a lot (M4-9). Every send happens under mu and
// never blocks, so a slow stream never holds the listener.
type AdminHub struct {
	mu     sync.Mutex
	lots   map[int64]map[*AdminSub]struct{}
	closed bool
}

// NewAdminHub returns an empty hub.
func NewAdminHub() *AdminHub {
	return &AdminHub{lots: make(map[int64]map[*AdminSub]struct{})}
}

// Subscribe registers a subscriber for the lot. The returned func
// unsubscribes and is idempotent. After Close the subscriber is closed.
func (h *AdminHub) Subscribe(lotID int64) (*AdminSub, func()) {
	s := &AdminSub{alerts: make(chan struct{}, 1), reservations: make(chan ReservationEvent, ReservationQueueCap)}
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.closed {
		s.close()
		return s, func() {}
	}
	subs := h.lots[lotID]
	if subs == nil {
		subs = make(map[*AdminSub]struct{})
		h.lots[lotID] = subs
	}
	subs[s] = struct{}{}
	return s, func() { h.unsubscribe(lotID, s) }
}

func (h *AdminHub) unsubscribe(lotID int64, s *AdminSub) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if s.closed {
		return
	}
	s.close()
	subs := h.lots[lotID]
	delete(subs, s)
	if len(subs) == 0 {
		delete(h.lots, lotID)
	}
}

// AlertChanged handles an alert_changed notification. The alert id is not
// needed: the stream re-reads the count and the latest open alert.
func (h *AdminHub) AlertChanged(lotID int64, _ uuid.UUID) {
	h.mu.Lock()
	defer h.mu.Unlock()
	for s := range h.lots[lotID] {
		s.signal()
	}
}

// ReservationChanged handles a reservation_changed notification. A full
// queue drops its oldest event; the hub is the only sender, so the send
// after the drop cannot block.
func (h *AdminHub) ReservationChanged(lotID int64, publicID uuid.UUID, status string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	ev := ReservationEvent{ID: publicID, Status: status}
	for s := range h.lots[lotID] {
		select {
		case s.reservations <- ev:
		default:
			select {
			case <-s.reservations:
			default:
			}
			s.reservations <- ev
		}
	}
}

// Resync signals every subscriber's alerts: notifications sent while the
// listener was disconnected are lost, so the streams re-read the count. The
// listener calls it after every connect. Lost reservation events cannot be
// replayed; the web refetches on reconnect.
func (h *AdminHub) Resync() {
	h.mu.Lock()
	defer h.mu.Unlock()
	for _, subs := range h.lots {
		for s := range subs {
			s.signal()
		}
	}
}

// Close ends every subscriber. Later calls, changes and subscriptions are
// safe. Shutdown calls it so open admin streams end at once.
func (h *AdminHub) Close() {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.closed {
		return
	}
	h.closed = true
	for _, subs := range h.lots {
		for s := range subs {
			s.close()
		}
	}
	clear(h.lots)
}
