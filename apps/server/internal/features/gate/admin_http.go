package gate

import (
	"context"
	"log/slog"
	"net/http"
	"net/url"
	"time"

	"github.com/google/uuid"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/apperr"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/authz"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/errcodes"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/admin"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/keyset"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/ratelimit"
	"github.com/XYZLZ/MyPark/apps/server/internal/transport/http/httpx"
	"github.com/XYZLZ/MyPark/apps/server/internal/transport/http/response"
	"github.com/XYZLZ/MyPark/apps/server/internal/transport/http/router"
)

// PilotFunc resolves the lot the admin endpoints act on (P10).
type PilotFunc func(ctx context.Context) (admin.Lot, error)

// AdminHandler serves the admin stay endpoints.
type AdminHandler struct {
	admin *Admin
	pilot PilotFunc
	log   *slog.Logger
}

// NewAdminHandler returns an AdminHandler.
func NewAdminHandler(a *Admin, pilot PilotFunc, log *slog.Logger) *AdminHandler {
	return &AdminHandler{admin: a, pilot: pilot, log: log}
}

// Register adds the admin stay routes to r.
func (h *AdminHandler) Register(r *router.Router) {
	write := router.Policy{Roles: router.AdminOnly, Limit: &ratelimit.AdminWriteUser}
	r.Handle("GET /v1/admin/stays", router.Policy{Roles: router.AdminOnly}, h.list)
	r.Handle("GET /v1/admin/stays/{id}", router.Policy{Roles: router.AdminOnly}, h.get)
	r.Handle("POST /v1/admin/stays/{id}/lost-ticket", write, h.lost)
	r.Handle("POST /v1/admin/stays/{id}/force-close", write, h.forceClose)
}

// stayID reads the path id; a malformed one becomes uuid.Nil, which matches
// no stay, so it answers the same 404 as an unknown one.
func stayID(r *http.Request) uuid.UUID {
	id, err := uuid.Parse(r.PathValue("id"))
	if err != nil {
		return uuid.Nil
	}
	return id
}

// parseInstant reads an RFC 3339 query value. An empty value is nil.
func parseInstant(field, raw string) (*time.Time, error) {
	if raw == "" {
		return nil, nil
	}
	t, err := time.Parse(time.RFC3339, raw)
	if err != nil {
		return nil, keyset.FieldError(field, "pattern", "date-time")
	}
	t = t.UTC()
	return &t, nil
}

// stayFilter reads and validates the list query.
func stayFilter(v url.Values) (StayFilter, error) {
	var f StayFilter
	var err error
	if f.Limit, err = keyset.ParseAdminLimit(v.Get("limit")); err != nil {
		return f, err
	}
	switch st := Status(v.Get("status")); st {
	case "", StatusEntryPending, StatusActive, StatusPaid, StatusExited, StatusVoided:
		f.Status = st
	default:
		return f, keyset.FieldError("status", "oneof", "entry_pending active paid exited voided")
	}
	switch c := v.Get("credential"); c {
	case "", KindTicket, KindReservation, KindEmployeeCard:
		f.Credential = c
	default:
		return f, keyset.FieldError("credential", "oneof", "ticket reservation employee_card")
	}
	if f.From, err = parseInstant("from", v.Get("from")); err != nil {
		return f, err
	}
	if f.To, err = parseInstant("to", v.Get("to")); err != nil {
		return f, err
	}
	if f.From != nil && f.To != nil && f.To.Before(*f.From) {
		return f, keyset.FieldError("to", "after", "from")
	}
	if c := v.Get("cursor"); c != "" {
		at, id, err := keyset.DecodeField(c)
		if err != nil {
			return f, err
		}
		f.After = &Cursor{AcceptedAt: at, PublicID: id}
	}
	return f, nil
}

func (h *AdminHandler) principal(w http.ResponseWriter, r *http.Request) (authz.Principal, bool) {
	p, ok := authz.PrincipalFrom(r.Context())
	if !ok {
		httpx.WriteError(w, r, h.log, apperr.Unauthenticated(errcodes.AuthUnauthenticated))
	}
	return p, ok
}

func (h *AdminHandler) list(w http.ResponseWriter, r *http.Request) {
	p, ok := h.principal(w, r)
	if !ok {
		return
	}
	f, err := stayFilter(r.URL.Query())
	var lot admin.Lot
	if err == nil {
		lot, err = h.pilot(r.Context())
	}
	var rows []AdminStay
	var next string
	if err == nil {
		rows, next, err = h.admin.List(r.Context(), p, lot.ID, f)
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
	var detail AdminStayDetail
	if err == nil {
		detail, err = h.admin.Get(r.Context(), p, lot.ID, stayID(r))
	}
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	response.OK(w, r, http.StatusOK, detail)
}

// reasonRequest is the body of both stay mutations.
type reasonRequest struct {
	Reason string `json:"reason"`
}

// mutate decodes the reason and runs do on the pilot lot.
func (h *AdminHandler) mutate(w http.ResponseWriter, r *http.Request,
	do func(ctx context.Context, p authz.Principal, lotID int64, id uuid.UUID, reason string) (any, error)) {
	p, ok := h.principal(w, r)
	if !ok {
		return
	}
	req, err := httpx.DecodeJSONStrict[reasonRequest](r)
	var lot admin.Lot
	if err == nil {
		lot, err = h.pilot(r.Context())
	}
	var out any
	if err == nil {
		out, err = do(r.Context(), p, lot.ID, stayID(r), req.Reason)
	}
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	response.OK(w, r, http.StatusOK, out)
}

func (h *AdminHandler) forceClose(w http.ResponseWriter, r *http.Request) {
	h.mutate(w, r, func(ctx context.Context, p authz.Principal, lotID int64, id uuid.UUID, reason string) (any, error) {
		return h.admin.ForceClose(ctx, p, lotID, id, reason)
	})
}

// lost answers the new ticket code once; nothing here logs the answer.
func (h *AdminHandler) lost(w http.ResponseWriter, r *http.Request) {
	h.mutate(w, r, func(ctx context.Context, p authz.Principal, lotID int64, id uuid.UUID, reason string) (any, error) {
		return h.admin.MarkLost(ctx, p, lotID, id, reason)
	})
}
