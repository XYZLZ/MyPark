package lots

import (
	"context"
	"log/slog"
	"net/http"
	"time"

	"github.com/google/uuid"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/apperr"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/authz"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/errcodes"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/keyset"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/ratelimit"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/validation"
	"github.com/XYZLZ/MyPark/apps/server/internal/transport/http/httpx"
	"github.com/XYZLZ/MyPark/apps/server/internal/transport/http/response"
	"github.com/XYZLZ/MyPark/apps/server/internal/transport/http/router"
)

// ClosuresHandler serves the admin closure endpoints.
type ClosuresHandler struct {
	svc *Closures
	log *slog.Logger
}

// NewClosuresHandler returns a ClosuresHandler.
func NewClosuresHandler(svc *Closures, log *slog.Logger) *ClosuresHandler {
	return &ClosuresHandler{svc: svc, log: log}
}

// Register adds the closure routes to r.
func (h *ClosuresHandler) Register(r *router.Router) {
	write := router.Policy{Roles: router.AdminOnly, Limit: &ratelimit.AdminWriteUser}
	r.Handle("GET /v1/admin/lot/closures", router.Policy{Roles: router.AdminOnly}, h.list)
	r.Handle("POST /v1/admin/lot/closures", write, h.schedule)
	r.Handle("POST /v1/admin/lot/closures/{id}/end", write, h.settle((*Closures).End))
	r.Handle("POST /v1/admin/lot/closures/{id}/cancel", write, h.settle((*Closures).Cancel))
}

// scheduleRequest is the POST body; the service checks the times and reason.
type scheduleRequest struct {
	StartsAt *time.Time `json:"starts_at"`
	EndsAt   *time.Time `json:"ends_at"`
	Reason   string     `json:"reason"`
}

func (h *ClosuresHandler) principal(w http.ResponseWriter, r *http.Request) (authz.Principal, bool) {
	p, ok := authz.PrincipalFrom(r.Context())
	if !ok {
		httpx.WriteError(w, r, h.log, apperr.Unauthenticated(errcodes.AuthUnauthenticated))
	}
	return p, ok
}

func (h *ClosuresHandler) list(w http.ResponseWriter, r *http.Request) {
	p, ok := h.principal(w, r)
	if !ok {
		return
	}
	q := r.URL.Query()
	state := ClosureState(q.Get("state"))
	switch state {
	case "", ClosureUpcoming, ClosureActive, ClosurePast:
	default:
		httpx.WriteError(w, r, h.log, keyset.FieldError("state", "oneof", "upcoming active past"))
		return
	}
	limit, err := keyset.ParseAdminLimit(q.Get("limit"))
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	rows, next, err := h.svc.List(r.Context(), p, state, q.Get("cursor"), limit)
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	page := response.Page{Limit: limit}
	if next != "" {
		page.NextCursor = &next
	}
	response.List(w, r, rows, page)
}

func (h *ClosuresHandler) schedule(w http.ResponseWriter, r *http.Request) {
	p, ok := h.principal(w, r)
	if !ok {
		return
	}
	req, err := httpx.DecodeJSONStrict[scheduleRequest](r)
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	if req.StartsAt == nil {
		httpx.WriteError(w, r, h.log, httpx.InvalidFields(validation.FieldError{Field: "starts_at", Rule: "required"}))
		return
	}
	res, err := h.svc.Schedule(r.Context(), p, ScheduleInput{StartsAt: *req.StartsAt, EndsAt: req.EndsAt, Reason: req.Reason})
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	response.OK(w, r, http.StatusCreated, res)
}

// settle serves end and cancel. A malformed id is the same 404 as an unknown one.
func (h *ClosuresHandler) settle(act func(*Closures, context.Context, authz.Principal, uuid.UUID, string) (Closure, error)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		p, ok := h.principal(w, r)
		if !ok {
			return
		}
		req, err := httpx.DecodeJSONStrict[reasonRequest](r)
		if err != nil {
			httpx.WriteError(w, r, h.log, err)
			return
		}
		id, err := uuid.Parse(r.PathValue("id"))
		if err != nil {
			httpx.WriteError(w, r, h.log, apperr.NotFound(errcodes.LotClosureNotFound))
			return
		}
		cl, err := act(h.svc, r.Context(), p, id, req.Reason)
		if err != nil {
			httpx.WriteError(w, r, h.log, err)
			return
		}
		response.OK(w, r, http.StatusOK, cl)
	}
}
