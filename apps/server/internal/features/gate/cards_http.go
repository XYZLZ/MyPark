package gate

import (
	"log/slog"
	"net/http"
	"time"

	"github.com/google/uuid"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/apperr"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/authz"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/errcodes"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/keyset"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/ratelimit"
	"github.com/XYZLZ/MyPark/apps/server/internal/transport/http/httpx"
	"github.com/XYZLZ/MyPark/apps/server/internal/transport/http/response"
	"github.com/XYZLZ/MyPark/apps/server/internal/transport/http/router"
)

// CardsHandler serves the admin employee card endpoints.
type CardsHandler struct {
	svc *Cards
	log *slog.Logger
}

// NewCardsHandler returns a CardsHandler.
func NewCardsHandler(svc *Cards, log *slog.Logger) *CardsHandler {
	return &CardsHandler{svc: svc, log: log}
}

// Register adds the admin employee card routes to r.
func (h *CardsHandler) Register(r *router.Router) {
	write := router.Policy{Roles: router.AdminOnly, Limit: &ratelimit.AdminWriteUser}
	r.Handle("GET /v1/admin/employee-cards", router.Policy{Roles: router.AdminOnly}, h.list)
	r.Handle("POST /v1/admin/employee-cards", write, h.register)
	r.Handle("POST /v1/admin/employee-cards/{id}/revoke", write, h.revoke)
	r.Handle("GET /v1/admin/employee-cards/{id}/stays", router.Policy{Roles: router.AdminOnly}, h.stays)
}

// registerCardRequest is the body of a registration. card_uid is read once and
// never stored, echoed or logged.
type registerCardRequest struct {
	CardUID      string `json:"card_uid"`
	HolderName   string `json:"holder_name"`
	EmployeeCode string `json:"employee_code"`
	Reason       string `json:"reason"`
}

func (h *CardsHandler) principal(w http.ResponseWriter, r *http.Request) (authz.Principal, bool) {
	p, ok := authz.PrincipalFrom(r.Context())
	if !ok {
		httpx.WriteError(w, r, h.log, apperr.Unauthenticated(errcodes.AuthUnauthenticated))
	}
	return p, ok
}

// cardID reads the path id; a malformed one is the same 404 as an unknown one.
func cardID(r *http.Request) (uuid.UUID, error) {
	id, err := uuid.Parse(r.PathValue("id"))
	if err != nil {
		return uuid.Nil, apperr.NotFound(errcodes.CardNotFound)
	}
	return id, nil
}

func (h *CardsHandler) list(w http.ResponseWriter, r *http.Request) {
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
	rows, next, err := h.svc.List(r.Context(), p, CardFilter{
		Status: q.Get("status"), Q: q.Get("q"), Cursor: q.Get("cursor"), Limit: limit,
	})
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	writePage(w, r, rows, next, limit)
}

func (h *CardsHandler) register(w http.ResponseWriter, r *http.Request) {
	p, ok := h.principal(w, r)
	if !ok {
		return
	}
	req, err := httpx.DecodeJSONStrict[registerCardRequest](r)
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	card, err := h.svc.Register(r.Context(), p, RegisterInput(req))
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	response.OK(w, r, http.StatusCreated, card)
}

func (h *CardsHandler) revoke(w http.ResponseWriter, r *http.Request) {
	p, ok := h.principal(w, r)
	if !ok {
		return
	}
	req, err := httpx.DecodeJSONStrict[reasonRequest](r)
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	id, err := cardID(r)
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	card, err := h.svc.Revoke(r.Context(), p, id, req.Reason)
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	response.OK(w, r, http.StatusOK, card)
}

func (h *CardsHandler) stays(w http.ResponseWriter, r *http.Request) {
	p, ok := h.principal(w, r)
	if !ok {
		return
	}
	id, err := cardID(r)
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	q := r.URL.Query()
	limit, err := keyset.ParseAdminLimit(q.Get("limit"))
	var after *Cursor
	if err == nil && q.Get("cursor") != "" {
		var at time.Time
		var pid uuid.UUID
		if at, pid, err = keyset.DecodeField(q.Get("cursor")); err == nil {
			after = &Cursor{AcceptedAt: at, PublicID: pid}
		}
	}
	var rows []AdminStay
	var next string
	if err == nil {
		rows, next, err = h.svc.Stays(r.Context(), p, id, after, limit)
	}
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	writePage(w, r, rows, next, limit)
}

// writePage answers a keyset page.
func writePage[T any](w http.ResponseWriter, r *http.Request, rows []T, next string, limit int) {
	page := response.Page{Limit: limit}
	if next != "" {
		page.NextCursor = &next
	}
	response.List(w, r, rows, page)
}
