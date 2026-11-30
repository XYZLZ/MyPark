// Package desk serves the staff desk endpoints (U-16): admitting a walk-in
// with a ticket, and, in later tasks, sending a driver to an overflow place
// and the desk history.
package desk

import (
	"log/slog"
	"net/http"

	"github.com/google/uuid"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/apperr"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/authz"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/errcodes"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/gate"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/overflow"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/ratelimit"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/validation"
	"github.com/XYZLZ/MyPark/apps/server/internal/transport/http/httpx"
	"github.com/XYZLZ/MyPark/apps/server/internal/transport/http/response"
	"github.com/XYZLZ/MyPark/apps/server/internal/transport/http/router"
)

// Handler serves the desk endpoints. Later tasks add the overflow passes and
// the history.
type Handler struct {
	gate   *gate.Admin
	passes *overflow.Passes
	pilot  gate.PilotFunc
	log    *slog.Logger
}

// NewHandler returns a Handler.
func NewHandler(g *gate.Admin, passes *overflow.Passes, pilot gate.PilotFunc, log *slog.Logger) *Handler {
	return &Handler{gate: g, passes: passes, pilot: pilot, log: log}
}

// Register adds the desk routes to r.
func (h *Handler) Register(r *router.Router) {
	r.Handle("POST /v1/admin/desk/tickets",
		router.Policy{Roles: router.AdminOnly, Limit: &ratelimit.AdminWriteUser}, h.admit)
	r.Handle("POST /v1/admin/desk/overflow-passes",
		router.Policy{Roles: router.AdminOnly, Limit: &ratelimit.AdminWriteUser}, h.issuePass)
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

// passRequest is the body of an overflow pass. Like the admit body, the email
// goes to the outbox payload and nowhere else.
type passRequest struct {
	PlaceID  string `json:"place_id"`
	Plate    string `json:"plate"`
	Email    string `json:"email"`
	Locale   string `json:"locale"`
	Delivery string `json:"delivery"`
	Reason   string `json:"reason"`
}

// issuePass answers the new pass, its code (once) and the place with its
// counts. Nothing here logs the answer.
func (h *Handler) issuePass(w http.ResponseWriter, r *http.Request) {
	p, ok := authz.PrincipalFrom(r.Context())
	if !ok {
		httpx.WriteError(w, r, h.log, apperr.Unauthenticated(errcodes.AuthUnauthenticated))
		return
	}
	req, err := httpx.DecodeJSONStrict[passRequest](r)
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	placeID, err := uuid.Parse(req.PlaceID)
	if err != nil {
		httpx.WriteError(w, r, h.log, httpx.InvalidFields(validation.FieldError{Field: "place_id", Rule: "uuid"}))
		return
	}
	res, err := h.passes.Issue(r.Context(), p, overflow.IssueInput{
		PlaceID: placeID, Plate: req.Plate, Email: req.Email, Locale: req.Locale, Delivery: req.Delivery, Reason: req.Reason,
	})
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	response.OK(w, r, http.StatusCreated, res)
}
