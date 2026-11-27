package monitoring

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

// Handler serves the admin alert, refund and audit endpoints.
type Handler struct {
	svc   *Service
	pilot func(context.Context) (admin.Lot, error)
	log   *slog.Logger
}

// NewHandler returns a Handler. pilot resolves the lot the endpoints act on.
func NewHandler(s *Service, pilot func(context.Context) (admin.Lot, error), log *slog.Logger) *Handler {
	return &Handler{svc: s, pilot: pilot, log: log}
}

// Register adds the five monitoring routes to r.
func (h *Handler) Register(r *router.Router) {
	read := router.Policy{Roles: router.AdminOnly}
	write := router.Policy{Roles: router.AdminOnly, Limit: &ratelimit.AdminWriteUser}
	r.Handle("GET /v1/admin/reconciliation", read, h.listAlerts)
	r.Handle("GET /v1/admin/reconciliation/{id}", read, h.getAlert)
	r.Handle("POST /v1/admin/reconciliation/{id}/resolve", write, h.resolve)
	r.Handle("POST /v1/admin/payments/{id}/refund", write, h.refund)
	r.Handle("GET /v1/admin/audit", read, h.listAudit)
}

func (h *Handler) principal(w http.ResponseWriter, r *http.Request) (authz.Principal, bool) {
	p, ok := authz.PrincipalFrom(r.Context())
	if !ok {
		httpx.WriteError(w, r, h.log, apperr.Unauthenticated(errcodes.AuthUnauthenticated))
	}
	return p, ok
}

// idOrNil parses a path id; a malformed one becomes uuid.Nil, which no row
// has, so it answers the same 404 as an unknown id.
func idOrNil(s string) uuid.UUID {
	id, err := uuid.Parse(s)
	if err != nil {
		return uuid.Nil
	}
	return id
}

func writePage[T any](w http.ResponseWriter, r *http.Request, rows []T, limit int, next string) {
	page := response.Page{Limit: limit}
	if next != "" {
		page.NextCursor = &next
	}
	response.List(w, r, rows, page)
}

func (h *Handler) listAlerts(w http.ResponseWriter, r *http.Request) {
	p, ok := h.principal(w, r)
	if !ok {
		return
	}
	f, err := ParseAlertFilter(r.URL.Query())
	var lot admin.Lot
	if err == nil {
		lot, err = h.pilot(r.Context())
	}
	var rows []AlertSummary
	var next string
	if err == nil {
		rows, next, err = h.svc.ListAlerts(r.Context(), p, lot.ID, f)
	}
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	writePage(w, r, rows, f.Limit, next)
}

func (h *Handler) getAlert(w http.ResponseWriter, r *http.Request) {
	p, ok := h.principal(w, r)
	if !ok {
		return
	}
	lot, err := h.pilot(r.Context())
	var d AlertDetail
	if err == nil {
		d, err = h.svc.GetAlert(r.Context(), p, lot.ID, idOrNil(r.PathValue("id")))
	}
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	response.OK(w, r, http.StatusOK, d)
}

type resolveRequest struct {
	Note string `json:"note"`
}

func (h *Handler) resolve(w http.ResponseWriter, r *http.Request) {
	p, ok := h.principal(w, r)
	if !ok {
		return
	}
	req, err := httpx.DecodeJSONStrict[resolveRequest](r)
	var lot admin.Lot
	if err == nil {
		lot, err = h.pilot(r.Context())
	}
	var d AlertDetail
	if err == nil {
		d, err = h.svc.ResolveAlert(r.Context(), p, lot.ID, idOrNil(r.PathValue("id")), req.Note)
	}
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	response.OK(w, r, http.StatusOK, d)
}

type refundRequest struct {
	Reason  string  `json:"reason"`
	AlertID *string `json:"alert_id"`
}

func (h *Handler) refund(w http.ResponseWriter, r *http.Request) {
	p, ok := h.principal(w, r)
	if !ok {
		return
	}
	req, err := httpx.DecodeJSONStrict[refundRequest](r)
	in := RefundInput{Reason: req.Reason}
	if err == nil && req.AlertID != nil {
		id, perr := uuid.Parse(*req.AlertID)
		if perr != nil {
			err = keyset.FieldError("alert_id", "uuid", "")
		} else {
			in.AlertID = &id
		}
	}
	var lot admin.Lot
	if err == nil {
		lot, err = h.pilot(r.Context())
	}
	var res RefundResult
	if err == nil {
		res, err = h.svc.RefundPayment(r.Context(), p, lot.ID, idOrNil(r.PathValue("id")), in)
	}
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	response.OK(w, r, http.StatusOK, res)
}

func (h *Handler) listAudit(w http.ResponseWriter, r *http.Request) {
	p, ok := h.principal(w, r)
	if !ok {
		return
	}
	lot, err := h.pilot(r.Context())
	var f AuditFilter
	if err == nil {
		f, err = ParseAuditFilter(r.URL.Query(), lot.Timezone)
	}
	var rows []AuditEntry
	var next string
	if err == nil {
		rows, next, err = h.svc.ListAudit(r.Context(), p, f)
	}
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	writePage(w, r, rows, f.Limit, next)
}
