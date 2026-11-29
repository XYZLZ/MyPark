package lots

import (
	"context"
	"log/slog"
	"net/http"
	"strings"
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

// spaceHookTimeout bounds the guard hook that runs after a committed change (design D12).
const spaceHookTimeout = 3 * time.Second

// SpaceHook runs after a committed admin space change so the assigned space
// guard can reassign at once (design D12). An error is logged, never returned:
// the change already committed and the 30 s guard tick heals.
type SpaceHook interface {
	SpaceChanged(ctx context.Context, lotID int64, code string) error
}

// AdminHandler serves the admin lot endpoints.
type AdminHandler struct {
	svc    *Admin
	v      *validation.Validator
	log    *slog.Logger
	spaces SpaceHook
}

// NewAdminHandler returns an AdminHandler. spaces is optional (nil is skipped).
func NewAdminHandler(svc *Admin, v *validation.Validator, log *slog.Logger, spaces SpaceHook) *AdminHandler {
	return &AdminHandler{svc: svc, v: v, log: log, spaces: spaces}
}

// spaceChanged runs the hook once the admin transaction has committed. It is
// never called inside it: a hook that took the assignment lock while the admin
// transaction held a space row lock could deadlock a confirm (D12).
func (h *AdminHandler) spaceChanged(ctx context.Context, code string) {
	if h.spaces == nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), spaceHookTimeout)
	defer cancel()
	lotID, err := h.svc.PilotLotID(ctx)
	if err == nil {
		err = h.spaces.SpaceChanged(ctx, lotID, code)
	}
	if err != nil {
		h.log.WarnContext(ctx, "lots: space guard hook failed; the next tick heals", "space", code, "err", err)
	}
}

// Register adds the admin lot routes to r.
func (h *AdminHandler) Register(r *router.Router) {
	h.registerLayout(r)
	r.Handle("GET /v1/admin/lot", router.Policy{Roles: router.AdminOnly}, h.get)
	r.Handle("PATCH /v1/admin/lot", router.Policy{Roles: router.AdminOnly, Limit: &ratelimit.AdminWriteUser}, h.update)
	r.Handle("GET /v1/admin/spaces", router.Policy{Roles: router.AdminOnly}, h.listSpaces)
	r.Handle("POST /v1/admin/spaces", router.Policy{Roles: router.AdminOnly, Limit: &ratelimit.AdminWriteUser}, h.createSpace)
	r.Handle("PATCH /v1/admin/spaces/{code}", router.Policy{Roles: router.AdminOnly, Limit: &ratelimit.AdminWriteUser}, h.updateSpace)
	r.Handle("POST /v1/admin/spaces/{code}/retire", router.Policy{Roles: router.AdminOnly, Limit: &ratelimit.AdminWriteUser}, h.retireSpace)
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
	f := SpaceFilter{Status: q.Get("status"), Q: q.Get("q"), Cursor: q.Get("cursor"), Limit: limit}
	for _, param := range []struct {
		name string
		dst  *uuid.NullUUID
	}{{"level", &f.Level}, {"block", &f.Block}} {
		raw := q.Get(param.name)
		if raw == "" {
			continue
		}
		id, err := uuid.Parse(raw)
		if err != nil {
			httpx.WriteError(w, r, h.log, keyset.FieldError(param.name, "uuid", ""))
			return
		}
		*param.dst = uuid.NullUUID{UUID: id, Valid: true}
	}
	spaces, next, err := h.svc.ListSpaces(r.Context(), p, f)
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
		// Back in service can free a waiting booking, out of service strands one.
		h.spaceChanged(r.Context(), space.Code)
		response.OK(w, r, http.StatusOK, space)
	}
}

// createSpaceRequest and updateSpaceRequest are strict, so PATCH refuses a
// code (the code never changes).
type createSpaceRequest struct {
	Code    string `json:"code"`
	BlockID string `json:"block_id"`
	Kind    string `json:"kind"`
	Reason  string `json:"reason"`
}

type updateSpaceRequest struct {
	BlockID string `json:"block_id"`
	Kind    string `json:"kind"`
	Reason  string `json:"reason"`
}

// spaceKinds is the oneof parameter of the kind field.
const spaceKinds = "standard accessible"

// spaceInput checks the shared fields of a create or edit body. The service
// normalizes and checks the code and the reason.
func spaceInput(code, blockID, kind, reason string, withCode bool) (SpaceInput, error) {
	var bad []validation.FieldError
	add := func(field, rule, param string) {
		bad = append(bad, validation.FieldError{Field: field, Rule: rule, Param: param})
	}
	if withCode && code == "" {
		add("code", "required", "")
	}
	in := SpaceInput{Code: code, Kind: kind, Reason: reason}
	if blockID == "" {
		add("block_id", "required", "")
	} else if id, err := uuid.Parse(blockID); err != nil {
		add("block_id", "uuid", "")
	} else {
		in.BlockID = id
	}
	switch kind {
	case "":
		add("kind", "required", "")
	case "standard", "accessible":
	default:
		add("kind", "oneof", spaceKinds)
	}
	if len(bad) > 0 {
		return SpaceInput{}, httpx.InvalidFields(bad...)
	}
	return in, nil
}

func (h *AdminHandler) createSpace(w http.ResponseWriter, r *http.Request) {
	p, ok := h.principal(w, r)
	if !ok {
		return
	}
	req, err := httpx.DecodeJSONStrict[createSpaceRequest](r)
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	in, err := spaceInput(req.Code, req.BlockID, req.Kind, req.Reason, true)
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	space, err := h.svc.CreateSpace(r.Context(), p, in)
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	response.OK(w, r, http.StatusCreated, space)
}

func (h *AdminHandler) updateSpace(w http.ResponseWriter, r *http.Request) {
	p, ok := h.principal(w, r)
	if !ok {
		return
	}
	req, err := httpx.DecodeJSONStrict[updateSpaceRequest](r)
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	in, err := spaceInput("", req.BlockID, req.Kind, req.Reason, false)
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	space, err := h.svc.UpdateSpace(r.Context(), p, r.PathValue("code"), in)
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	// A kind change can strand a booking on the wrong kind of space (F13); the
	// guard finds nothing to do for a block-only edit.
	h.spaceChanged(r.Context(), space.Code)
	response.OK(w, r, http.StatusOK, space)
}

func (h *AdminHandler) retireSpace(w http.ResponseWriter, r *http.Request) {
	p, ok := h.principal(w, r)
	if !ok {
		return
	}
	req, err := httpx.DecodeJSONStrict[reasonRequest](r)
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	space, err := h.svc.RetireSpace(r.Context(), p, r.PathValue("code"), req.Reason)
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	h.spaceChanged(r.Context(), space.Code)
	response.OK(w, r, http.StatusOK, space)
}
