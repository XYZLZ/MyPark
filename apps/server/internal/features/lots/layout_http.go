package lots

import (
	"net/http"
	"strings"

	"github.com/google/uuid"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/apperr"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/errcodes"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/ratelimit"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/validation"
	"github.com/XYZLZ/MyPark/apps/server/internal/transport/http/httpx"
	"github.com/XYZLZ/MyPark/apps/server/internal/transport/http/response"
	"github.com/XYZLZ/MyPark/apps/server/internal/transport/http/router"
)

// registerLayout adds the level and block routes to r.
func (h *AdminHandler) registerLayout(r *router.Router) {
	write := router.Policy{Roles: router.AdminOnly, Limit: &ratelimit.AdminWriteUser}
	r.Handle("GET /v1/admin/levels", router.Policy{Roles: router.AdminOnly}, h.listLevels)
	r.Handle("POST /v1/admin/levels", write, h.createLevel)
	r.Handle("PATCH /v1/admin/levels/{id}", write, h.updateLevel)
	r.Handle("POST /v1/admin/levels/{id}/retire", write, h.retireLevel)
	r.Handle("POST /v1/admin/blocks", write, h.createBlock)
	r.Handle("PATCH /v1/admin/blocks/{id}", write, h.updateBlock)
	r.Handle("POST /v1/admin/blocks/{id}/retire", write, h.retireBlock)
}

// layoutRequest is the body of every level and block create or edit. Sort is
// a pointer so a missing field is told apart from 0.
type layoutRequest struct {
	LevelID string `json:"level_id"`
	Code    string `json:"code"`
	Name    string `json:"name"`
	Sort    *int   `json:"sort"`
	Reason  string `json:"reason"`
}

// layoutValues carries the trimmed values for validation.
type layoutValues struct {
	Name string `json:"name" validate:"min=1,max=40"`
	Sort int    `json:"sort" validate:"min=0,max=999"`
}

// decodeLayout reads a create or edit body. withCode and withLevel say which
// extra fields the request must carry.
func (h *AdminHandler) decodeLayout(r *http.Request, withCode, withLevel bool) (BlockInput, error) {
	req, err := httpx.DecodeJSONStrict[layoutRequest](r)
	if err != nil {
		return BlockInput{}, err
	}
	var missing []validation.FieldError
	require := func(field string, absent bool) {
		if absent {
			missing = append(missing, validation.FieldError{Field: field, Rule: "required"})
		}
	}
	require("name", strings.TrimSpace(req.Name) == "")
	require("sort", req.Sort == nil)
	require("code", withCode && req.Code == "")
	require("level_id", withLevel && req.LevelID == "")
	if len(missing) > 0 {
		return BlockInput{}, httpx.InvalidFields(missing...)
	}
	vals := layoutValues{Name: strings.TrimSpace(req.Name), Sort: *req.Sort}
	if err := httpx.Validate(h.v, vals); err != nil {
		return BlockInput{}, err
	}
	in := BlockInput{Code: req.Code, Name: vals.Name, Sort: vals.Sort, Reason: req.Reason}
	if withLevel {
		if in.LevelID, err = uuid.Parse(req.LevelID); err != nil {
			return BlockInput{}, httpx.InvalidFields(validation.FieldError{Field: "level_id", Rule: "uuid"})
		}
	}
	return in, nil
}

func (h *AdminHandler) listLevels(w http.ResponseWriter, r *http.Request) {
	p, ok := h.principal(w, r)
	if !ok {
		return
	}
	levels, err := h.svc.ListLevels(r.Context(), p)
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	response.OK(w, r, http.StatusOK, levels)
}

func (h *AdminHandler) createLevel(w http.ResponseWriter, r *http.Request) {
	p, ok := h.principal(w, r)
	if !ok {
		return
	}
	in, err := h.decodeLayout(r, true, false)
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	level, err := h.svc.CreateLevel(r.Context(), p, LevelInput{Code: in.Code, Name: in.Name, Sort: in.Sort, Reason: in.Reason})
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	response.OK(w, r, http.StatusCreated, level)
}

func (h *AdminHandler) updateLevel(w http.ResponseWriter, r *http.Request) {
	p, ok := h.principal(w, r)
	if !ok {
		return
	}
	in, err := h.decodeLayout(r, false, false)
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	id, err := uuid.Parse(r.PathValue("id"))
	if err != nil {
		httpx.WriteError(w, r, h.log, apperr.NotFound(errcodes.LevelNotFound))
		return
	}
	level, err := h.svc.UpdateLevel(r.Context(), p, id, LevelInput{Name: in.Name, Sort: in.Sort, Reason: in.Reason})
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	response.OK(w, r, http.StatusOK, level)
}

func (h *AdminHandler) retireLevel(w http.ResponseWriter, r *http.Request) {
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
		httpx.WriteError(w, r, h.log, apperr.NotFound(errcodes.LevelNotFound))
		return
	}
	level, err := h.svc.RetireLevel(r.Context(), p, id, req.Reason)
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	response.OK(w, r, http.StatusOK, level)
}

func (h *AdminHandler) createBlock(w http.ResponseWriter, r *http.Request) {
	p, ok := h.principal(w, r)
	if !ok {
		return
	}
	in, err := h.decodeLayout(r, true, true)
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	block, err := h.svc.CreateBlock(r.Context(), p, in)
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	response.OK(w, r, http.StatusCreated, block)
}

func (h *AdminHandler) updateBlock(w http.ResponseWriter, r *http.Request) {
	p, ok := h.principal(w, r)
	if !ok {
		return
	}
	in, err := h.decodeLayout(r, false, false)
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	id, err := uuid.Parse(r.PathValue("id"))
	if err != nil {
		httpx.WriteError(w, r, h.log, apperr.NotFound(errcodes.BlockNotFound))
		return
	}
	block, err := h.svc.UpdateBlock(r.Context(), p, id, in)
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	response.OK(w, r, http.StatusOK, block)
}

func (h *AdminHandler) retireBlock(w http.ResponseWriter, r *http.Request) {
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
		httpx.WriteError(w, r, h.log, apperr.NotFound(errcodes.BlockNotFound))
		return
	}
	block, err := h.svc.RetireBlock(r.Context(), p, id, req.Reason)
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	response.OK(w, r, http.StatusOK, block)
}
