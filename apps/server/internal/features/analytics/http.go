package analytics

import (
	"context"
	"log/slog"
	"net/http"
	"strconv"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/apperr"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/authz"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/errcodes"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/admin"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/clock"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/ratelimit"
	"github.com/XYZLZ/MyPark/apps/server/internal/transport/http/httpx"
	"github.com/XYZLZ/MyPark/apps/server/internal/transport/http/response"
	"github.com/XYZLZ/MyPark/apps/server/internal/transport/http/router"
)

// PilotFunc resolves the lot the analytics endpoints read (P10); the handler
// needs its time zone to parse a range before the service call.
type PilotFunc func(ctx context.Context) (admin.Lot, error)

// Handler serves the admin analytics reads and their CSV twins.
type Handler struct {
	svc   *Service
	pilot PilotFunc
	clk   clock.Clock
	log   *slog.Logger
}

// NewHandler returns a Handler.
func NewHandler(s *Service, pilot func(context.Context) (admin.Lot, error), clk clock.Clock, log *slog.Logger) *Handler {
	return &Handler{svc: s, pilot: pilot, clk: clk, log: log}
}

// Register adds the ten analytics routes to r. All share one per-admin rate
// limit (A13, U4).
func (h *Handler) Register(r *router.Router) {
	pol := router.Policy{Roles: router.AdminOnly, Limit: &ratelimit.AnalyticsReadUser}
	for _, t := range []Table{TableOccupancy, TableHeatmap, TablePeaks, TableReservations, TableRevenue} {
		r.Handle("GET /v1/admin/analytics/"+string(t), pol, h.view(t))
		r.Handle("GET /v1/admin/analytics/"+string(t)+".csv", pol, h.csv(t))
	}
}

// parsed reads and validates the query: the range first, then the filters the
// table accepts (D3). Unknown parameters are ignored, as in the other admin lists.
func (h *Handler) parsed(r *http.Request, t Table) (Range, Filters, error) {
	lot, err := h.pilot(r.Context())
	if err != nil {
		return Range{}, Filters{}, err
	}
	q := r.URL.Query()
	rng, err := ParseRange(q.Get("from"), q.Get("to"), h.clk.Now(), lot.Timezone)
	if err != nil {
		return Range{}, Filters{}, err
	}
	f, err := ParseFilters(t, q, rng)
	if err != nil {
		return Range{}, Filters{}, err
	}
	return rng, f, nil
}

func (h *Handler) principal(w http.ResponseWriter, r *http.Request) (authz.Principal, bool) {
	p, ok := authz.PrincipalFrom(r.Context())
	if !ok {
		httpx.WriteError(w, r, h.log, apperr.Unauthenticated(errcodes.AuthUnauthenticated))
	}
	return p, ok
}

func (h *Handler) view(t Table) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		p, ok := h.principal(w, r)
		if !ok {
			return
		}
		rng, f, err := h.parsed(r, t)
		if err != nil {
			httpx.WriteError(w, r, h.log, err)
			return
		}
		var out any
		switch t {
		case TableOccupancy:
			out, err = h.svc.Occupancy(r.Context(), p, rng, f)
		case TableHeatmap:
			out, err = h.svc.Heatmap(r.Context(), p, rng, f)
		case TablePeaks:
			out, err = h.svc.Peaks(r.Context(), p, rng, f)
		case TableReservations:
			if f.Group == "" {
				out, err = h.svc.Reservations(r.Context(), p, rng, f)
			} else {
				out, err = h.svc.ReservationPeriods(r.Context(), p, rng, f)
			}
		default:
			if f.Group == "" {
				out, err = h.svc.Revenue(r.Context(), p, rng, f)
			} else {
				out, err = h.svc.RevenueReport(r.Context(), p, rng, f)
			}
		}
		if err != nil {
			httpx.WriteError(w, r, h.log, err)
			return
		}
		response.OK(w, r, http.StatusOK, out)
	}
}

func (h *Handler) csv(t Table) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		p, ok := h.principal(w, r)
		if !ok {
			return
		}
		rng, f, err := h.parsed(r, t)
		if err != nil {
			httpx.WriteError(w, r, h.log, err)
			return
		}
		body, name, err := h.svc.Export(r.Context(), p, t, rng, f)
		if err != nil {
			httpx.WriteError(w, r, h.log, err)
			return
		}
		hd := w.Header()
		hd.Set("Content-Type", "text/csv; charset=utf-8")
		hd.Set("Content-Disposition", `attachment; filename="`+name+`"`)
		hd.Set("Cache-Control", "no-store")
		hd.Set("Content-Length", strconv.Itoa(len(body)))
		w.WriteHeader(http.StatusOK)
		if _, err := w.Write(body); err != nil {
			h.log.Warn("analytics csv write", "error", err)
		}
	}
}
