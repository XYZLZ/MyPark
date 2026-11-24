package ops

import (
	"log/slog"
	"net/http"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/apperr"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/authz"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/errcodes"
	"github.com/XYZLZ/MyPark/apps/server/internal/transport/http/httpx"
	"github.com/XYZLZ/MyPark/apps/server/internal/transport/http/response"
	"github.com/XYZLZ/MyPark/apps/server/internal/transport/http/router"
)

// Handler serves the admin ops endpoints.
type Handler struct {
	ops *Ops
	log *slog.Logger
}

// NewHandler returns a Handler.
func NewHandler(o *Ops, log *slog.Logger) *Handler { return &Handler{ops: o, log: log} }

// Register adds the ops routes to r.
func (h *Handler) Register(r *router.Router) {
	r.Handle("GET /v1/admin/dashboard", router.Policy{Roles: router.AdminOnly}, h.dashboard)
}

func (h *Handler) dashboard(w http.ResponseWriter, r *http.Request) {
	p, ok := authz.PrincipalFrom(r.Context())
	if !ok {
		httpx.WriteError(w, r, h.log, apperr.Unauthenticated(errcodes.AuthUnauthenticated))
		return
	}
	d, err := h.ops.Dashboard(r.Context(), p)
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	response.OK(w, r, http.StatusOK, d)
}
