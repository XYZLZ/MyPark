package lots

import (
	"log/slog"
	"net/http"
	"strings"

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

// AdminHandler serves the admin lot endpoints.
type AdminHandler struct {
	svc *Admin
	v   *validation.Validator
	log *slog.Logger
}

// NewAdminHandler returns an AdminHandler.
func NewAdminHandler(svc *Admin, v *validation.Validator, log *slog.Logger) *AdminHandler {
	return &AdminHandler{svc: svc, v: v, log: log}
}

// Register adds the admin lot routes to r.
func (h *AdminHandler) Register(r *router.Router) {
	h.registerLayout(r)
	r.Handle("GET /v1/admin/lot", router.Policy{Roles: router.AdminOnly}, h.get)
	r.Handle("PATCH /v1/admin/lot", router.Policy{Roles: router.AdminOnly, Limit: &ratelimit.AdminWriteUser}, h.update)
	r.Handle("GET /v1/admin/spaces", router.Policy{Roles: router.AdminOnly}, h.listSpaces)
	r.Handle("POST /v1/admin/spaces/{code}/out-of-service", router.Policy{Roles: router.AdminOnly, Limit: &ratelimit.AdminWriteUser}, h.setService(false))
	r.Handle("POST /v1/admin/spaces/{code}/in-service", router.Policy{Roles: router.AdminOnly, Limit: &ratelimit.AdminWriteUser}, h.setService(true))
}

// updateLotRequest is the PATCH body. Latitude and longitude are required but
// nullable, so they are read as Nullable and checked by hand; the other
// rules live on updateLotValues and the service.
type updateLotRequest struct {
	Name         string                  `json:"name"`
	Address      string                  `json:"address"`
	Latitude     httpx.Nullable[float64] `json:"latitude"`
	Longitude    httpx.Nullable[float64] `json:"longitude"`
	OpeningHours *OpeningHours           `json:"opening_hours"`
	Reason       string                  `json:"reason"`
}

// updateLotValues carries the trimmed values for validation.
type updateLotValues struct {
	Name      string   `json:"name" validate:"min=1,max=120"`
	Address   string   `json:"address" validate:"min=1,max=200"`
	Latitude  *float64 `json:"latitude" validate:"omitnil,min=-90,max=90"`
	Longitude *float64 `json:"longitude" validate:"omitnil,min=-180,max=180"`
}

func (h *AdminHandler) principal(w http.ResponseWriter, r *http.Request) (authz.Principal, bool) {
	p, ok := authz.PrincipalFrom(r.Context())
	if !ok {
		httpx.WriteError(w, r, h.log, apperr.Unauthenticated(errcodes.AuthUnauthenticated))
	}
	return p, ok
}

func (h *AdminHandler) get(w http.ResponseWriter, r *http.Request) {
	p, ok := h.principal(w, r)
	if !ok {
		return
	}
	lot, err := h.svc.Get(r.Context(), p)
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	response.OK(w, r, http.StatusOK, lot)
}

func (h *AdminHandler) update(w http.ResponseWriter, r *http.Request) {
	p, ok := h.principal(w, r)
	if !ok {
		return
	}
	in, err := h.decodeUpdate(r)
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	lot, err := h.svc.Update(r.Context(), p, in)
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	response.OK(w, r, http.StatusOK, lot)
}

// decodeUpdate reads and validates the body. The service checks the opening
// hours and the reason.
func (h *AdminHandler) decodeUpdate(r *http.Request) (LotUpdate, error) {
	req, err := httpx.DecodeJSONStrict[updateLotRequest](r)
	if err != nil {
		return LotUpdate{}, err
	}
	vals := updateLotValues{Name: strings.TrimSpace(req.Name), Address: strings.TrimSpace(req.Address)}
	in := LotUpdate{Name: vals.Name, Address: vals.Address, Reason: req.Reason}
	if req.Latitude.Set && !req.Latitude.Null {
		vals.Latitude, in.Latitude = &req.Latitude.Value, &req.Latitude.Value
	}
	if req.Longitude.Set && !req.Longitude.Null {
		vals.Longitude, in.Longitude = &req.Longitude.Value, &req.Longitude.Value
	}
	if err := httpx.Validate(h.v, vals); err != nil {
		return LotUpdate{}, err
	}
	var missing []validation.FieldError
	if !req.Latitude.Set {
		missing = append(missing, validation.FieldError{Field: "latitude", Rule: "required"})
	}
	if !req.Longitude.Set {
		missing = append(missing, validation.FieldError{Field: "longitude", Rule: "required"})
	}
	if req.OpeningHours == nil {
		missing = append(missing, validation.FieldError{Field: "opening_hours", Rule: "required"})
	} else {
		in.OpeningHours = *req.OpeningHours
	}
	if len(missing) > 0 {
		return LotUpdate{}, httpx.InvalidFields(missing...)
	}
	return in, nil
}

// reasonRequest is the body of the space service endpoints.
type reasonRequest struct {
	Reason string `json:"reason"`
}

func (h *AdminHandler) listSpaces(w http.ResponseWriter, r *http.Request) {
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
	spaces, next, err := h.svc.ListSpaces(r.Context(), p, SpaceFilter{
		Status: q.Get("status"), Q: q.Get("q"), Cursor: q.Get("cursor"), Limit: limit,
	})
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	page := response.Page{Limit: limit}
	if next != "" {
		page.NextCursor = &next
	}
	response.List(w, r, spaces, page)
}

func (h *AdminHandler) setService(inService bool) http.HandlerFunc {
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
		space, err := h.svc.SetSpaceService(r.Context(), p, r.PathValue("code"), inService, req.Reason)
		if err != nil {
			httpx.WriteError(w, r, h.log, err)
			return
		}
		response.OK(w, r, http.StatusOK, space)
	}
}
