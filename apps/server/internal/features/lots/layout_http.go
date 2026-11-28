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

// Per-operation bodies: DecodeJSONStrict rejects a field an operation does
// not declare (422 unknown_field). Sort is a pointer so a missing field is
// told apart from 0.
type createLevelRequest struct {
	Code   string `json:"code"`
	Name   string `json:"name"`
	Sort   *int   `json:"sort"`
	Reason string `json:"reason"`
}

type updateLayoutRequest struct {
	Name   string `json:"name"`
	Sort   *int   `json:"sort"`
	Reason string `json:"reason"`
}

type createBlockRequest struct {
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

// checkLayout reports the missing fields, then validates name and sort.
func (h *AdminHandler) checkLayout(name string, sort *int, absent ...validation.FieldError) (layoutValues, error) {
	missing := absent
	if strings.TrimSpace(name) == "" {
		missing = append(missing, validation.FieldError{Field: "name", Rule: "required"})
	}
	if sort == nil {
		missing = append(missing, validation.FieldError{Field: "sort", Rule: "required"})
	}
	if len(missing) > 0 {
		return layoutValues{}, httpx.InvalidFields(missing...)
	}
	vals := layoutValues{Name: strings.TrimSpace(name), Sort: *sort}
	return vals, httpx.Validate(h.v, vals)
}

func required(field string, absent bool) []validation.FieldError {
	if !absent {
		return nil
	}
	return []validation.FieldError{{Field: field, Rule: "required"}}
}

func (h *AdminHandler) decodeCreateLevel(r *http.Request) (LevelInput, error) {
	req, err := httpx.DecodeJSONStrict[createLevelRequest](r)
	if err != nil {
		return LevelInput{}, err
	}
	vals, err := h.checkLayout(req.Name, req.Sort, required("code", req.Code == "")...)
	if err != nil {
		return LevelInput{}, err
	}
	return LevelInput{Code: req.Code, Name: vals.Name, Sort: vals.Sort, Reason: req.Reason}, nil
}

func (h *AdminHandler) decodeEditLayout(r *http.Request) (LevelInput, error) {
	req, err := httpx.DecodeJSONStrict[updateLayoutRequest](r)
	if err != nil {
		return LevelInput{}, err
	}
	vals, err := h.checkLayout(req.Name, req.Sort)
	if err != nil {
		return LevelInput{}, err
	}
	return LevelInput{Name: vals.Name, Sort: vals.Sort, Reason: req.Reason}, nil
}

func (h *AdminHandler) decodeCreateBlock(r *http.Request) (BlockInput, error) {
	req, err := httpx.DecodeJSONStrict[createBlockRequest](r)
	if err != nil {
		return BlockInput{}, err
	}
	absent := append(required("level_id", req.LevelID == ""), required("code", req.Code == "")...)
	vals, err := h.checkLayout(req.Name, req.Sort, absent...)
	if err != nil {
		return BlockInput{}, err
	}
	levelID, err := uuid.Parse(req.LevelID)
	if err != nil {
		return BlockInput{}, httpx.InvalidFields(validation.FieldError{Field: "level_id", Rule: "uuid"})
	}
	return BlockInput{LevelID: levelID, Code: req.Code, Name: vals.Name, Sort: vals.Sort, Reason: req.Reason}, nil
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
	response.List(w, r, levels, response.Page{Limit: len(levels)})
}

func (h *AdminHandler) createLevel(w http.ResponseWriter, r *http.Request) {
	p, ok := h.principal(w, r)
	if !ok {
		return
	}
	in, err := h.decodeCreateLevel(r)
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	level, err := h.svc.CreateLevel(r.Context(), p, in)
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
	id, err := uuid.Parse(r.PathValue("id"))
	if err != nil {
		httpx.WriteError(w, r, h.log, apperr.NotFound(errcodes.LevelNotFound))
		return
	}
	in, err := h.decodeEditLayout(r)
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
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
	id, err := uuid.Parse(r.PathValue("id"))
	if err != nil {
		httpx.WriteError(w, r, h.log, apperr.NotFound(errcodes.LevelNotFound))
		return
	}
	req, err := httpx.DecodeJSONStrict[reasonRequest](r)
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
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
	in, err := h.decodeCreateBlock(r)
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
	id, err := uuid.Parse(r.PathValue("id"))
	if err != nil {
		httpx.WriteError(w, r, h.log, apperr.NotFound(errcodes.BlockNotFound))
		return
	}
	in, err := h.decodeEditLayout(r)
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	block, err := h.svc.UpdateBlock(r.Context(), p, id, BlockInput{Name: in.Name, Sort: in.Sort, Reason: in.Reason})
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
	id, err := uuid.Parse(r.PathValue("id"))
	if err != nil {
		httpx.WriteError(w, r, h.log, apperr.NotFound(errcodes.BlockNotFound))
		return
	}
	req, err := httpx.DecodeJSONStrict[reasonRequest](r)
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	block, err := h.svc.RetireBlock(r.Context(), p, id, req.Reason)
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	response.OK(w, r, http.StatusOK, block)
}
