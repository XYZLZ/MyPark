package users

import (
	"context"
	"log/slog"
	"net/http"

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

// DirectoryHandler serves the admin user directory endpoints.
type DirectoryHandler struct {
	svc   *Directory
	pilot PilotFunc
	log   *slog.Logger
}

// NewDirectoryHandler returns a DirectoryHandler.
func NewDirectoryHandler(svc *Directory, pilot PilotFunc, log *slog.Logger) *DirectoryHandler {
	return &DirectoryHandler{svc: svc, pilot: pilot, log: log}
}

// Register adds the admin user directory routes to r.
func (h *DirectoryHandler) Register(r *router.Router) {
	read := router.Policy{Roles: router.AdminOnly}
	write := router.Policy{Roles: router.AdminOnly, Limit: &ratelimit.AdminWriteUser}
	r.Handle("GET /v1/admin/users", read, h.list)
	r.Handle("GET /v1/admin/users/{id}", read, h.get)
	r.Handle("POST /v1/admin/users/{id}/suspend", write, h.suspend)
	r.Handle("POST /v1/admin/users/{id}/reactivate", write, h.reactivate)
}

func (h *DirectoryHandler) principal(w http.ResponseWriter, r *http.Request) (authz.Principal, bool) {
	p, ok := authz.PrincipalFrom(r.Context())
	if !ok {
		httpx.WriteError(w, r, h.log, apperr.Unauthenticated(errcodes.AuthUnauthenticated))
	}
	return p, ok
}

// userID reads the path id; a malformed one is the same 404 as an unknown one.
func userID(r *http.Request) (uuid.UUID, error) {
	id, err := uuid.Parse(r.PathValue("id"))
	if err != nil {
		return uuid.Nil, apperr.NotFound(errcodes.UserNotFound)
	}
	return id, nil
}

func (h *DirectoryHandler) list(w http.ResponseWriter, r *http.Request) {
	p, ok := h.principal(w, r)
	if !ok {
		return
	}
	q := r.URL.Query()
	limit, err := keyset.ParseAdminLimit(q.Get("limit"))
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	rows, next, err := h.svc.List(r.Context(), p, UserFilter{
		Q: q.Get("q"), Status: q.Get("status"), Role: q.Get("role"), Cursor: q.Get("cursor"), Limit: limit,
	})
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

func (h *DirectoryHandler) get(w http.ResponseWriter, r *http.Request) {
	p, ok := h.principal(w, r)
	if !ok {
		return
	}
	id, err := userID(r)
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	lot, err := h.pilot(r.Context())
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	detail, err := h.svc.Get(r.Context(), p, lot.ID, id)
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	response.OK(w, r, http.StatusOK, detail)
}

// reasonRequest is the body of the suspend and reactivate actions.
type reasonRequest struct {
	Reason string `json:"reason"`
}

// action reads what both user actions share: the principal, the reason body,
// the path id and the pilot lot.
func (h *DirectoryHandler) action(w http.ResponseWriter, r *http.Request) (p authz.Principal, lotID int64, id uuid.UUID, reason string, ok bool) {
	if p, ok = h.principal(w, r); !ok {
		return
	}
	req, err := httpx.DecodeJSONStrict[reasonRequest](r)
	if err == nil {
		id, err = userID(r)
	}
	var lot admin.Lot
	if err == nil {
		lot, err = h.pilot(r.Context())
	}
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return p, 0, uuid.Nil, "", false
	}
	return p, lot.ID, id, req.Reason, true
}

func (h *DirectoryHandler) suspend(w http.ResponseWriter, r *http.Request) {
	p, lotID, id, reason, ok := h.action(w, r)
	if !ok {
		return
	}
	res, err := h.svc.Suspend(r.Context(), p, lotID, id, reason)
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	response.OK(w, r, http.StatusOK, res)
}

func (h *DirectoryHandler) reactivate(w http.ResponseWriter, r *http.Request) {
	p, lotID, id, reason, ok := h.action(w, r)
	if !ok {
		return
	}
	detail, err := h.svc.Reactivate(r.Context(), p, lotID, id, reason)
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	response.OK(w, r, http.StatusOK, detail)
}
