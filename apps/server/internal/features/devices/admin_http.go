package devices

import (
	"log/slog"
	"net/http"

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

// AdminHandler serves the admin device endpoints.
type AdminHandler struct {
	svc *Admin
	log *slog.Logger
}

// NewAdminHandler returns an AdminHandler.
func NewAdminHandler(svc *Admin, log *slog.Logger) *AdminHandler {
	return &AdminHandler{svc: svc, log: log}
}

// Register adds the admin device routes to r.
func (h *AdminHandler) Register(r *router.Router) {
	write := router.Policy{Roles: router.AdminOnly, Limit: &ratelimit.AdminWriteUser}
	r.Handle("GET /v1/admin/devices", router.Policy{Roles: router.AdminOnly}, h.list)
	r.Handle("POST /v1/admin/devices", write, h.create)
	r.Handle("POST /v1/admin/devices/{id}/rotate-key", write, h.rotateKey)
	r.Handle("POST /v1/admin/devices/{id}/disable", write, h.disable)
}

// DeviceSecretResult is the body of a create and a rotate: the device and its
// secret, shown once (contract DeviceSecretResult).
type DeviceSecretResult struct {
	Device AdminDevice `json:"device"`
	Secret string      `json:"secret"`
}

type createDeviceRequest struct {
	Kind   authz.DeviceKind `json:"kind"`
	Name   string           `json:"name"`
	Reason string           `json:"reason"`
}

type reasonRequest struct {
	Reason string `json:"reason"`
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
	q := r.URL.Query()
	limit, err := keyset.ParseAdminLimit(q.Get("limit"))
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	rows, next, err := h.svc.List(r.Context(), p, DeviceFilter{
		Kind: q.Get("kind"), Status: q.Get("status"), Cursor: q.Get("cursor"), Limit: limit,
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

func (h *AdminHandler) create(w http.ResponseWriter, r *http.Request) {
	p, ok := h.principal(w, r)
	if !ok {
		return
	}
	req, err := httpx.DecodeJSONStrict[createDeviceRequest](r)
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	dev, secret, err := h.svc.Create(r.Context(), p, CreateInput(req))
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	writeSecret(w, r, http.StatusCreated, dev, secret)
}

func (h *AdminHandler) rotateKey(w http.ResponseWriter, r *http.Request) {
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
		httpx.WriteError(w, r, h.log, apperr.NotFound(errcodes.DeviceNotFound))
		return
	}
	dev, secret, err := h.svc.RotateKey(r.Context(), p, id, req.Reason)
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	writeSecret(w, r, http.StatusOK, dev, secret)
}

func (h *AdminHandler) disable(w http.ResponseWriter, r *http.Request) {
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
		httpx.WriteError(w, r, h.log, apperr.NotFound(errcodes.DeviceNotFound))
		return
	}
	dev, err := h.svc.Disable(r.Context(), p, id, req.Reason)
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	response.OK(w, r, http.StatusOK, dev)
}

// writeSecret answers a create or a rotate. The secret is shown once, so no
// cache or proxy may keep the response.
func writeSecret(w http.ResponseWriter, r *http.Request, status int, dev AdminDevice, secret string) {
	w.Header().Set("Cache-Control", "no-store")
	response.OK(w, r, status, DeviceSecretResult{Device: dev, Secret: secret})
}
