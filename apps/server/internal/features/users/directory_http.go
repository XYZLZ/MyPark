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
	r.Handle("GET /v1/admin/users", read, h.list)
	r.Handle("GET /v1/admin/users/{id}", read, h.get)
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
