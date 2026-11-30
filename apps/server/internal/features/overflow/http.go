package overflow

import (
	"log/slog"
	"net/http"
	"strings"
	"unicode"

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

// Handler serves the admin overflow place endpoints.
type Handler struct {
	svc    *Admin
	passes *Passes
	v      *validation.Validator
	log    *slog.Logger
}

// NewHandler returns a Handler.
func NewHandler(svc *Admin, passes *Passes, v *validation.Validator, log *slog.Logger) *Handler {
	return &Handler{svc: svc, passes: passes, v: v, log: log}
}

// Register adds the overflow place routes to r.
func (h *Handler) Register(r *router.Router) {
	write := router.Policy{Roles: router.AdminOnly, Limit: &ratelimit.AdminWriteUser}
	r.Handle("GET /v1/admin/overflow-places", router.Policy{Roles: router.AdminOnly}, h.list)
	r.Handle("POST /v1/admin/overflow-places", write, h.create)
	r.Handle("PATCH /v1/admin/overflow-places/{id}", write, h.update)
	r.Handle("POST /v1/admin/overflow-places/{id}/retire", write, h.retire)
	r.Handle("GET /v1/admin/overflow-places/{id}/passes", router.Policy{Roles: router.AdminOnly}, h.listPasses)
	r.Handle("POST /v1/admin/overflow-passes/{id}/void", write, h.voidPass)
	r.Handle("GET /v1/admin/overflow-places/{id}/attendants", router.Policy{Roles: router.AdminOnly}, h.listAttendants)
	r.Handle("POST /v1/admin/overflow-places/{id}/attendants", write, h.inviteAttendant)
	r.Handle("POST /v1/admin/attendants/{id}/revoke", write, h.revokeAttendant)

	// The attendant surface (D14): AttendantOnly, a live place check on every call.
	scan := router.Policy{Roles: router.AttendantOnly, Limit: &ratelimit.AttendantScanUser}
	attendantWrite := router.Policy{Roles: router.AttendantOnly, Limit: &ratelimit.AttendantWriteUser}
	r.Handle("GET /v1/attendant/me", router.Policy{Roles: router.AttendantOnly}, h.attendantMe)
	r.Handle("POST /v1/attendant/passes/scan", scan, h.scanPass)
	r.Handle("POST /v1/attendant/passes/{id}/check-in", attendantWrite, h.transitionPass(h.passes.CheckIn))
	r.Handle("POST /v1/attendant/passes/{id}/check-out", attendantWrite, h.transitionPass(h.passes.CheckOut))
}

// placeRequest is the create and PATCH body (PATCH is a full replacement).
// The numbers and the flag are pointers so a missing field is told apart from
// zero or false; the optional fields clear when omitted.
type placeRequest struct {
	Name      string   `json:"name"`
	Address   string   `json:"address"`
	MapsURL   *string  `json:"maps_url"`
	Latitude  *float64 `json:"latitude"`
	Longitude *float64 `json:"longitude"`
	Capacity  *int     `json:"capacity"`
	Active    *bool    `json:"active"`
	Reason    string   `json:"reason"`
}

type reasonRequest struct {
	Reason string `json:"reason"`
}

// placeValues carries the trimmed values for validation.
type placeValues struct {
	Name      string   `json:"name" validate:"min=1,max=80"`
	Address   string   `json:"address" validate:"min=1,max=200"`
	Latitude  *float64 `json:"latitude" validate:"omitnil,min=-90,max=90"`
	Longitude *float64 `json:"longitude" validate:"omitnil,min=-180,max=180"`
	Capacity  int      `json:"capacity" validate:"min=1,max=10000"`
}

func (h *Handler) principal(w http.ResponseWriter, r *http.Request) (authz.Principal, bool) {
	p, ok := authz.PrincipalFrom(r.Context())
	if !ok {
		httpx.WriteError(w, r, h.log, apperr.Unauthenticated(errcodes.AuthUnauthenticated))
	}
	return p, ok
}

// decode reads the body of a create or an edit: the required fields, the
// latitude/longitude pair, then the ranges. The maps link host is checked by
// the service.
func (h *Handler) decode(r *http.Request) (PlaceInput, error) {
	req, err := httpx.DecodeJSONStrict[placeRequest](r)
	if err != nil {
		return PlaceInput{}, err
	}
	vals := placeValues{
		Name: strings.TrimSpace(req.Name), Address: strings.TrimSpace(req.Address),
		Latitude: req.Latitude, Longitude: req.Longitude,
	}
	var missing []validation.FieldError
	if vals.Name == "" {
		missing = append(missing, validation.FieldError{Field: "name", Rule: "required"})
	}
	if vals.Address == "" {
		missing = append(missing, validation.FieldError{Field: "address", Rule: "required"})
	}
	if req.Capacity == nil {
		missing = append(missing, validation.FieldError{Field: "capacity", Rule: "required"})
	} else {
		vals.Capacity = *req.Capacity
	}
	if req.Active == nil {
		missing = append(missing, validation.FieldError{Field: "active", Rule: "required"})
	}
	if req.Latitude != nil && req.Longitude == nil {
		missing = append(missing, validation.FieldError{Field: "longitude", Rule: "required"})
	}
	if req.Longitude != nil && req.Latitude == nil {
		missing = append(missing, validation.FieldError{Field: "latitude", Rule: "required"})
	}
	for field, v := range map[string]string{"name": vals.Name, "address": vals.Address} {
		if strings.ContainsFunc(v, unsafeText) {
			missing = append(missing, validation.FieldError{Field: field, Rule: "pattern"})
		}
	}
	if len(missing) > 0 {
		return PlaceInput{}, httpx.InvalidFields(missing...)
	}
	if err := httpx.Validate(h.v, vals); err != nil {
		return PlaceInput{}, err
	}
	in := PlaceInput{
		Name: vals.Name, Address: vals.Address, Latitude: req.Latitude, Longitude: req.Longitude,
		Capacity: vals.Capacity, Active: *req.Active, Reason: req.Reason,
	}
	// An empty link is the same as none.
	if req.MapsURL != nil {
		if link := strings.TrimSpace(*req.MapsURL); link != "" {
			in.MapsURL = &link
		}
	}
	return in, nil
}

func (h *Handler) list(w http.ResponseWriter, r *http.Request) {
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
	places, next, err := h.svc.List(r.Context(), p, Filter{State: q.Get("state"), Cursor: q.Get("cursor"), Limit: limit})
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	page := response.Page{Limit: limit}
	if next != "" {
		page.NextCursor = &next
	}
	response.List(w, r, places, page)
}

func (h *Handler) create(w http.ResponseWriter, r *http.Request) {
	p, ok := h.principal(w, r)
	if !ok {
		return
	}
	in, err := h.decode(r)
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	out, err := h.svc.Create(r.Context(), p, in)
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	response.OK(w, r, http.StatusCreated, out)
}

// pathID parses the {id} segment before any body is read; a malformed id is
// the same 404 as an unknown one.
func (h *Handler) pathID(w http.ResponseWriter, r *http.Request) (uuid.UUID, bool) {
	id, err := uuid.Parse(r.PathValue("id"))
	if err != nil {
		httpx.WriteError(w, r, h.log, notFound())
		return uuid.Nil, false
	}
	return id, true
}

func (h *Handler) update(w http.ResponseWriter, r *http.Request) {
	p, ok := h.principal(w, r)
	if !ok {
		return
	}
	id, ok := h.pathID(w, r)
	if !ok {
		return
	}
	in, err := h.decode(r)
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	out, err := h.svc.Update(r.Context(), p, id, in)
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	response.OK(w, r, http.StatusOK, out)
}

func (h *Handler) retire(w http.ResponseWriter, r *http.Request) {
	p, ok := h.principal(w, r)
	if !ok {
		return
	}
	id, ok := h.pathID(w, r)
	if !ok {
		return
	}
	req, err := httpx.DecodeJSONStrict[reasonRequest](r)
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	out, err := h.svc.Retire(r.Context(), p, id, req.Reason)
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	response.OK(w, r, http.StatusOK, out)
}

// unsafeText reports a rune that must not reach an email subject or a page:
// control characters, the Unicode line and paragraph separators and the bidi
// controls (unicode.IsControl misses these).
func unsafeText(r rune) bool {
	return unicode.IsControl(r) || r == ' ' || r == ' ' ||
		(r >= '‪' && r <= '‮') || (r >= '⁦' && r <= '⁩')
}

func (h *Handler) listPasses(w http.ResponseWriter, r *http.Request) {
	p, ok := h.principal(w, r)
	if !ok {
		return
	}
	id, ok := h.pathID(w, r)
	if !ok {
		return
	}
	q := r.URL.Query()
	limit, err := keyset.ParseAdminLimit(q.Get("limit"))
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	passes, next, err := h.passes.ListForPlace(r.Context(), p, id, PassFilter{Status: q.Get("status"), Cursor: q.Get("cursor"), Limit: limit})
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	page := response.Page{Limit: limit}
	if next != "" {
		page.NextCursor = &next
	}
	response.List(w, r, passes, page)
}

// voidPass reads the pass id before the body; a malformed id is the same 404
// as an unknown one.
func (h *Handler) voidPass(w http.ResponseWriter, r *http.Request) {
	p, ok := h.principal(w, r)
	if !ok {
		return
	}
	id, err := uuid.Parse(r.PathValue("id"))
	if err != nil {
		httpx.WriteError(w, r, h.log, passNotFound())
		return
	}
	req, err := httpx.DecodeJSONStrict[reasonRequest](r)
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	out, err := h.passes.Void(r.Context(), p, id, req.Reason)
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	response.OK(w, r, http.StatusOK, out)
}
