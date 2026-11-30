// Package desk serves the staff desk endpoints (U-16): admitting a walk-in
// with a ticket, and, in later tasks, sending a driver to an overflow place
// and the desk history.
package desk

import (
	"log/slog"
	"net/http"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/apperr"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/authz"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/errcodes"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/gate"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/ratelimit"
	"github.com/XYZLZ/MyPark/apps/server/internal/transport/http/httpx"
	"github.com/XYZLZ/MyPark/apps/server/internal/transport/http/response"
	"github.com/XYZLZ/MyPark/apps/server/internal/transport/http/router"
)

// Handler serves the desk endpoints. Later tasks add the overflow passes and
// the history.
type Handler struct {
	gate  *gate.Admin
	pilot gate.PilotFunc
	log   *slog.Logger
}

// NewHandler returns a Handler.
func NewHandler(g *gate.Admin, pilot gate.PilotFunc, log *slog.Logger) *Handler {
	return &Handler{gate: g, pilot: pilot, log: log}
}

// Register adds the desk routes to r.
func (h *Handler) Register(r *router.Router) {
	r.Handle("POST /v1/admin/desk/tickets",
		router.Policy{Roles: router.AdminOnly, Limit: &ratelimit.AdminWriteUser}, h.admit)
}

// admitRequest is the body of a desk admit. The email is never echoed, stored
// or logged here: it goes to the outbox payload and nowhere else.
type admitRequest struct {
	Plate    string `json:"plate"`
	Email    string `json:"email"`
	Locale   string `json:"locale"`
	Delivery string `json:"delivery"`
	Reason   string `json:"reason"`
}

// admit answers the new stay and its ticket code, once. Nothing here logs the
// answer.
func (h *Handler) admit(w http.ResponseWriter, r *http.Request) {
	p, ok := authz.PrincipalFrom(r.Context())
	if !ok {
		httpx.WriteError(w, r, h.log, apperr.Unauthenticated(errcodes.AuthUnauthenticated))
		return
	}
	req, err := httpx.DecodeJSONStrict[admitRequest](r)
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	lot, err := h.pilot(r.Context())
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	res, err := h.gate.AdmitAtDesk(r.Context(), p, lot.ID, gate.DeskAdmitInput(req))
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	response.OK(w, r, http.StatusCreated, res)
}
