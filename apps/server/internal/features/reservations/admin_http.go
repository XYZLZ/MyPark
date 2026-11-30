package reservations

import (
	"context"
	"log/slog"
	"net/http"
	"net/url"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/apperr"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/authz"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/errcodes"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/admin"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/vehicles"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/keyset"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/ratelimit"
	"github.com/XYZLZ/MyPark/apps/server/internal/transport/http/httpx"
	"github.com/XYZLZ/MyPark/apps/server/internal/transport/http/response"
	"github.com/XYZLZ/MyPark/apps/server/internal/transport/http/router"
)

// maxSearchLen bounds the typed q, in characters.
const maxSearchLen = 100

// PilotFunc resolves the lot the admin endpoints act on (P10).
type PilotFunc func(ctx context.Context) (admin.Lot, error)

// AdminHandler serves the admin reservation endpoints.
type AdminHandler struct {
	svc   *Service
	pilot PilotFunc
	log   *slog.Logger
}

// NewAdminHandler returns an AdminHandler.
func NewAdminHandler(svc *Service, pilot PilotFunc, log *slog.Logger) *AdminHandler {
	return &AdminHandler{svc: svc, pilot: pilot, log: log}
}

// Register adds the admin reservation routes to r.
func (h *AdminHandler) Register(r *router.Router) {
	r.Handle("GET /v1/admin/reservations", router.Policy{Roles: router.AdminOnly}, h.list)
	r.Handle("GET /v1/admin/reservations/{id}", router.Policy{Roles: router.AdminOnly}, h.get)
	r.Handle("GET /v1/admin/arrival-exceptions", router.Policy{Roles: router.AdminOnly}, h.listArrivalExceptions)
	r.Handle("POST /v1/admin/reservations/{id}/cancel",
		router.Policy{Roles: router.AdminOnly, Limit: &ratelimit.AdminWriteUser}, h.cancel)
	r.Handle("POST /v1/admin/reservations/{id}/arrival-exceptions",
		router.Policy{Roles: router.AdminOnly, Limit: &ratelimit.AdminWriteUser}, h.reopen)
}

func (h *AdminHandler) principal(w http.ResponseWriter, r *http.Request) (authz.Principal, bool) {
	p, ok := authz.PrincipalFrom(r.Context())
	if !ok {
		httpx.WriteError(w, r, h.log, apperr.Unauthenticated(errcodes.AuthUnauthenticated))
	}
	return p, ok
}

// parseDay reads a YYYY-MM-DD query value as midnight in loc. An empty value is
// nil; any other shape is a 422 pattern.
func parseDay(field, raw string, loc *time.Location) (*time.Time, error) {
	if raw == "" {
		return nil, nil
	}
	d, err := time.ParseInLocation(time.DateOnly, raw, loc)
	if err != nil {
		return nil, keyset.FieldError(field, "pattern", "YYYY-MM-DD")
	}
	u := d.UTC()
	return &u, nil
}

// adminFilter reads and validates the list query. from and to are lot-local
// dates, inclusive: To becomes the midnight after the day.
func adminFilter(v url.Values, loc *time.Location) (AdminFilter, error) {
	var f AdminFilter
	limit, err := keyset.ParseAdminLimit(v.Get("limit"))
	if err != nil {
		return f, err
	}
	f.Limit = limit
	if st := v.Get("status"); st != "" {
		switch Status(st) {
		case StatusPendingPayment, StatusConfirmed, StatusCheckedIn, StatusCompleted,
			StatusCancelled, StatusExpiredUnpaid, StatusExpiredNoShow:
			f.Status = Status(st)
		default:
			return f, keyset.FieldError("status", "oneof", "pending_payment confirmed checked_in completed cancelled expired_unpaid expired_no_show")
		}
	}
	if f.From, err = parseDay("from", v.Get("from"), loc); err != nil {
		return f, err
	}
	to, err := parseDay("to", v.Get("to"), loc)
	if err != nil {
		return f, err
	}
	if to != nil {
		if f.From != nil && to.Before(*f.From) {
			return f, keyset.FieldError("to", "after", "from")
		}
		day := to.In(loc).AddDate(0, 0, 1).UTC()
		f.To = &day
	}
	q := v.Get("q")
	if utf8.RuneCountInString(q) > maxSearchLen {
		return f, keyset.FieldError("q", "max", "100")
	}
	if strings.ContainsFunc(q, func(r rune) bool { return r < 0x20 }) {
		return f, keyset.FieldError("q", "pattern", "")
	}
	f.Q = q
	if raw := strings.TrimSpace(v.Get("plate")); raw != "" {
		if f.Plate, _, err = vehicles.NormalizePlate(raw); err != nil {
			return f, err
		}
	}
	if c := v.Get("cursor"); c != "" {
		at, id, err := keyset.DecodeField(c)
		if err != nil {
			return f, err
		}
		f.After = &AdminCursor{CreatedAt: at, PublicID: id}
	}
	return f, nil
}

func (h *AdminHandler) list(w http.ResponseWriter, r *http.Request) {
	p, ok := h.principal(w, r)
	if !ok {
		return
	}
	lot, err := h.pilot(r.Context())
	var f AdminFilter
	if err == nil {
		f, err = adminFilter(r.URL.Query(), lot.Timezone)
	}
	var rows []AdminReservation
	var next string
	if err == nil {
		rows, next, err = h.svc.AdminList(r.Context(), p, lot.ID, f)
	}
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	page := response.Page{Limit: f.Limit}
	if next != "" {
		page.NextCursor = &next
	}
	response.List(w, r, rows, page)
}

func (h *AdminHandler) get(w http.ResponseWriter, r *http.Request) {
	p, ok := h.principal(w, r)
	if !ok {
		return
	}
	lot, err := h.pilot(r.Context())
	var detail AdminReservationDetail
	if err == nil {
		detail, err = h.svc.AdminGet(r.Context(), p, lot.ID, idOrNil(r.PathValue("id")))
	}
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	response.OK(w, r, http.StatusOK, detail)
}

// adminCancelRequest is the cancel body; the service checks both fields.
type adminCancelRequest struct {
	Reason string       `json:"reason"`
	Refund RefundChoice `json:"refund"`
}

func (h *AdminHandler) cancel(w http.ResponseWriter, r *http.Request) {
	p, ok := h.principal(w, r)
	if !ok {
		return
	}
	req, err := httpx.DecodeJSONStrict[adminCancelRequest](r)
	var lot admin.Lot
	if err == nil {
		lot, err = h.pilot(r.Context())
	}
	var detail AdminReservationDetail
	if err == nil {
		detail, err = h.svc.AdminCancel(r.Context(), p, lot.ID, idOrNil(r.PathValue("id")),
			AdminCancelInput(req))
	}
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	response.OK(w, r, http.StatusOK, detail)
}

// reopenRequest is the arrival exception body; the service checks both fields.
type reopenRequest struct {
	Reason        string `json:"reason"`
	ReopenMinutes *int   `json:"reopen_minutes"`
}

func (h *AdminHandler) reopen(w http.ResponseWriter, r *http.Request) {
	p, ok := h.principal(w, r)
	if !ok {
		return
	}
	req, err := httpx.DecodeJSONStrict[reopenRequest](r)
	var lot admin.Lot
	if err == nil {
		lot, err = h.pilot(r.Context())
	}
	var detail AdminReservationDetail
	if err == nil {
		detail, err = h.svc.ReopenArrival(r.Context(), p, lot.ID, idOrNil(r.PathValue("id")), ReopenInput(req))
	}
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	response.OK(w, r, http.StatusCreated, detail)
}
