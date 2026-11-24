package ops

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"strconv"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/apperr"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/authz"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/errcodes"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/admin"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/availability"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/clock"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database/dbgen"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/ratelimit"
	"github.com/XYZLZ/MyPark/apps/server/internal/transport/http/httpx"
	"github.com/XYZLZ/MyPark/apps/server/internal/transport/http/router"
	"github.com/XYZLZ/MyPark/apps/server/internal/transport/http/sse"
)

// StreamsPerAdmin is how many admin streams one admin may hold at once (P19).
const StreamsPerAdmin = 3

// Wire values and bounds of the admin stream.
const (
	streamPattern  = "GET /v1/admin/stream"
	streamRetryMS  = 3000
	capsRetryAfter = 10 * time.Second
	// streamReadTimeout bounds each re-read the stream makes after its
	// first frame (alerts, system status).
	streamReadTimeout = 2 * time.Second
)

// UserStreamCaps bounds the open admin streams, per user and in total. They
// are keyed by user, not IP: every admin arrives from the BFF's IP (P19).
type UserStreamCaps struct {
	perUser, total int

	mu     sync.Mutex
	open   int
	byUser map[int64]int
}

// NewUserStreamCaps returns caps of perUser streams per user and total
// streams overall.
func NewUserStreamCaps(perUser, total int) *UserStreamCaps {
	return &UserStreamCaps{perUser: perUser, total: total, byUser: make(map[int64]int)}
}

// Acquire takes a stream slot for the user. ok is false when either cap is
// reached. release frees the slot; calling it again does nothing.
func (c *UserStreamCaps) Acquire(userID int64) (release func(), ok bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.open >= c.total || c.byUser[userID] >= c.perUser {
		return func() {}, false
	}
	c.open++
	c.byUser[userID]++
	var once sync.Once
	return func() { once.Do(func() { c.release(userID) }) }, true
}

func (c *UserStreamCaps) release(userID int64) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.open--
	if c.byUser[userID]--; c.byUser[userID] <= 0 {
		delete(c.byUser, userID)
	}
}

// AlertBrief is the newest open alert in the `alerts` SSE event.
type AlertBrief struct {
	ID       uuid.UUID `json:"id"`
	Kind     string    `json:"kind"`
	OpenedAt time.Time `json:"opened_at"`
}

// AlertsSummary is the payload of the `alerts` SSE event. Latest is null when
// no alert is open.
type AlertsSummary struct {
	OpenCount int         `json:"open_count"`
	Latest    *AlertBrief `json:"latest"`
}

// Alerts reads the open alert count of a lot and its newest open alert.
func (o *Ops) Alerts(ctx context.Context, lotID int64) (AlertsSummary, error) {
	row, err := dbgen.New(o.pool).OpenAlertsSummary(ctx, lotID)
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		return AlertsSummary{}, nil
	case err != nil:
		return AlertsSummary{}, fmt.Errorf("ops: open alerts: %w", err)
	}
	return AlertsSummary{
		OpenCount: int(row.OpenCount),
		Latest:    &AlertBrief{ID: row.PublicID, Kind: row.Kind, OpenedAt: row.OpenedAt.Time.UTC()},
	}, nil
}

// StreamDeps are what the admin stream needs. Hub carries the availability
// and spaces pushes, Admin the alert and reservation changes; Ops reads the
// first frames and the re-reads. Timers drive the heartbeat, the system
// frame and the end of the stream at MaxAge (P15: jwt.AccessTTL).
type StreamDeps struct {
	Hub    *availability.Hub
	Admin  *AdminHub
	Ops    *Ops
	Caps   *UserStreamCaps
	Timers clock.Timers
	Clock  clock.Clock
	MaxAge time.Duration
	Log    *slog.Logger
}

// RegisterStream adds the admin stream route to r: admins only, rate limited
// per admin on connect (admin_stream_user), then capped by UserStreamCaps.
func RegisterStream(r *router.Router, h http.HandlerFunc) {
	r.Handle(streamPattern, router.Policy{Roles: router.AdminOnly, Limit: &ratelimit.AdminStreamUser}, h)
}

// streamStart is everything the stream writes before its first push.
type streamStart struct {
	version                      int64
	snap, spaces, alerts, system []byte
}

// NewStreamHandler serves the admin stream (M4-9, design §7) over the pilot
// lot: retry, then availability (the id is its version), the full spaces,
// alerts and system; then hub pushes, alerts on every alert change,
// reservations on every status change, and system then heartbeat every
// 15 s. It ends at MaxAge, so the client reconnects with a fresh token and a
// demoted admin loses the stream (P15), or when the client leaves, a write
// fails or a hub closes. Every error before the first frame is a JSON
// envelope: 403 for a non-admin, 429 over the caps.
func NewStreamHandler(d StreamDeps) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		p, ok := authz.PrincipalFrom(ctx)
		if !ok {
			httpx.WriteError(w, r, d.Log, apperr.Unauthenticated(errcodes.AuthUnauthenticated))
			return
		}
		if err := admin.Require(p); err != nil {
			httpx.WriteError(w, r, d.Log, err)
			return
		}
		release, ok := d.Caps.Acquire(p.UserID)
		if !ok {
			httpx.WriteError(w, r, d.Log, apperr.RateLimited(capsRetryAfter))
			return
		}
		defer release()
		lot, err := admin.PilotLot(ctx, dbgen.New(d.Ops.pool))
		if err != nil {
			httpx.WriteError(w, r, d.Log, err)
			return
		}

		// Subscribe first: a change committed while the first frames are read
		// is then pushed, and availability pushes not newer than the snapshot
		// are dropped.
		avail, unsubscribe := d.Hub.Subscribe(lot.ID, true)
		defer unsubscribe()
		adm, unsubscribeAdmin := d.Admin.Subscribe(lot.ID)
		defer unsubscribeAdmin()

		start, err := d.Ops.streamStart(ctx, lot.ID)
		if err != nil {
			httpx.WriteError(w, r, d.Log, err)
			return
		}
		sw, err := sse.New(w, availability.WriteTimeout)
		if err != nil {
			httpx.WriteError(w, r, d.Log, err)
			return
		}
		// Before the first write, so every period counts from the first frame.
		expired := make(chan struct{})
		stop := d.Timers.AfterFunc(d.MaxAge, func() { close(expired) })
		defer stop.Stop()
		ticker := d.Timers.NewTicker(availability.HeartbeatEvery)
		defer ticker.Stop()

		sent := start.version
		err = sw.Retry(streamRetryMS)
		for _, f := range []struct {
			name, id string
			data     []byte
		}{
			{"availability", strconv.FormatInt(sent, 10), start.snap},
			{"spaces", "", start.spaces},
			{"alerts", "", start.alerts},
			{"system", "", start.system},
		} {
			if err == nil {
				err = sw.Event(f.name, f.id, f.data)
			}
		}
		for err == nil {
			// Expiry first: a fake clock advanced past MaxAge leaves ticks
			// queued, and select picks among ready cases at random.
			select {
			case <-expired:
				return
			default:
			}
			select {
			case payload, ok := <-avail.Availability():
				if !ok {
					return
				}
				v, fresh := availability.NewerVersion(payload, sent)
				if !fresh {
					continue
				}
				sent = v
				err = sw.Event("availability", strconv.FormatInt(v, 10), payload)
			case msg, ok := <-avail.Spaces():
				if !ok {
					return
				}
				var b []byte
				if b, err = json.Marshal(msg); err == nil {
					err = sw.Event("spaces", "", b)
				}
			case _, ok := <-adm.Alerts():
				if !ok {
					return
				}
				if b, ok := d.reread(ctx, "alerts", lot.ID, d.Ops.alertsJSON); ok {
					err = sw.Event("alerts", "", b)
				}
			case ev, ok := <-adm.Reservations():
				if !ok {
					return
				}
				var b []byte
				if b, err = json.Marshal(ev); err == nil {
					err = sw.Event("reservations", "", b)
				}
			case <-ticker.C():
				if b, ok := d.reread(ctx, "system", lot.ID, d.Ops.systemJSON); ok {
					err = sw.Event("system", "", b)
				}
				if err == nil {
					err = availability.Heartbeat(sw, d.Clock.Now())
				}
			case <-expired:
				return
			case <-ctx.Done():
				return
			case <-d.Hub.Done():
				return
			}
		}
		d.Log.DebugContext(ctx, "admin stream: write failed, ending stream", "lot_id", lot.ID, "err", err)
	}
}

// reread runs one bounded re-read. A failure skips that frame and keeps the
// stream: the next change or tick reads again.
func (d StreamDeps) reread(ctx context.Context, what string, lotID int64,
	read func(context.Context, int64) ([]byte, error)) ([]byte, bool) {
	rctx, cancel := context.WithTimeout(ctx, streamReadTimeout)
	defer cancel()
	b, err := read(rctx, lotID)
	if err != nil {
		if ctx.Err() == nil {
			d.Log.WarnContext(ctx, "admin stream: re-read failed, frame skipped", "what", what, "lot_id", lotID, "err", err)
		}
		return nil, false
	}
	return b, true
}

// streamStart reads and encodes the first frames of the admin stream.
func (o *Ops) streamStart(ctx context.Context, lotID int64) (streamStart, error) {
	var s streamStart
	snap, err := o.avail.Snapshot(ctx, lotID)
	if err != nil {
		return s, err
	}
	s.version = snap.Version
	if s.snap, err = json.Marshal(snap); err != nil {
		return s, err
	}
	spaces, err := o.avail.Spaces(ctx, lotID)
	if err != nil {
		return s, err
	}
	if spaces == nil {
		spaces = []availability.SpaceState{}
	}
	if s.spaces, err = json.Marshal(availability.SpacesMsg{Full: true, Spaces: spaces}); err != nil {
		return s, err
	}
	if s.alerts, err = o.alertsJSON(ctx, lotID); err != nil {
		return s, err
	}
	s.system, err = o.systemJSON(ctx, lotID)
	return s, err
}

func (o *Ops) alertsJSON(ctx context.Context, lotID int64) ([]byte, error) {
	a, err := o.Alerts(ctx, lotID)
	if err != nil {
		return nil, err
	}
	return json.Marshal(a)
}

func (o *Ops) systemJSON(ctx context.Context, lotID int64) ([]byte, error) {
	s, err := o.Status(ctx, lotID)
	if err != nil {
		return nil, err
	}
	return json.Marshal(s)
}
