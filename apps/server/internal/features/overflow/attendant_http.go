package overflow

import (
	"context"
	"net/http"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/apperr"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/authz"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/errcodes"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/auth"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/validation"
	"github.com/XYZLZ/MyPark/apps/server/internal/transport/http/httpx"
	"github.com/XYZLZ/MyPark/apps/server/internal/transport/http/response"
)

// attendantInviteRequest is the invite body; unknown fields are refused.
type attendantInviteRequest struct {
	Email     string `json:"email" validate:"required,email,max=254"`
	FirstName string `json:"first_name" validate:"required,min=1,max=60"`
	LastName  string `json:"last_name" validate:"required,min=1,max=80"`
	Locale    string `json:"locale" validate:"omitempty,oneof=es-DO en"`
	Reason    string `json:"reason"`
}

func (h *Handler) listAttendants(w http.ResponseWriter, r *http.Request) {
	p, ok := h.principal(w, r)
	if !ok {
		return
	}
	id, ok := h.pathID(w, r)
	if !ok {
		return
	}
	out, err := h.svc.ListAttendants(r.Context(), p, id)
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	response.List(w, r, out, response.Page{Limit: len(out)})
}

func (h *Handler) inviteAttendant(w http.ResponseWriter, r *http.Request) {
	p, ok := h.principal(w, r)
	if !ok {
		return
	}
	id, ok := h.pathID(w, r)
	if !ok {
		return
	}
	req, err := httpx.DecodeJSONStrict[attendantInviteRequest](r)
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	// Normalize before validating, so a blank name fails validation instead of
	// reaching a database CHECK.
	req.Email = auth.NormalizeEmail(req.Email)
	req.FirstName = strings.TrimSpace(req.FirstName)
	req.LastName = strings.TrimSpace(req.LastName)
	req.Locale = strings.TrimSpace(req.Locale)
	if err := validateInvite(h.v, req); err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	out, created, err := h.svc.InviteAttendant(r.Context(), p, id, AttendantInviteInput(req))
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	status := http.StatusOK
	if created {
		status = http.StatusCreated
	}
	response.OK(w, r, status, out)
}

func validateInvite(v *validation.Validator, req attendantInviteRequest) error {
	if err := httpx.Validate(v, req); err != nil {
		return err
	}
	// The names reach an email greeting: no control or bidi characters.
	var bad []validation.FieldError
	for _, f := range []struct{ field, val string }{{"first_name", req.FirstName}, {"last_name", req.LastName}} {
		if strings.ContainsFunc(f.val, unsafeText) {
			bad = append(bad, validation.FieldError{Field: f.field, Rule: "pattern"})
		}
	}
	if len(bad) > 0 {
		return httpx.InvalidFields(bad...)
	}
	return nil
}

func (h *Handler) revokeAttendant(w http.ResponseWriter, r *http.Request) {
	p, ok := h.principal(w, r)
	if !ok {
		return
	}
	id, err := uuid.Parse(r.PathValue("id"))
	if err != nil {
		httpx.WriteError(w, r, h.log, apperr.NotFound(errcodes.AttendantNotFound))
		return
	}
	req, err := httpx.DecodeJSONStrict[reasonRequest](r)
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	out, err := h.svc.RevokeAttendant(r.Context(), p, id, req.Reason)
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	response.OK(w, r, http.StatusOK, out)
}

// scanMaxChars bounds the scanned text. A reservation QR (86 characters) is
// longer than a pass code on purpose: it must reach the scan as `unknown`
// and be audited, not be refused before it.
const scanMaxChars = 200

type scanRequest struct {
	Code string `json:"code"`
}

func (h *Handler) attendantMe(w http.ResponseWriter, r *http.Request) {
	p, ok := h.principal(w, r)
	if !ok {
		return
	}
	out, err := h.passes.Me(r.Context(), p)
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	response.OK(w, r, http.StatusOK, out)
}

func (h *Handler) scanPass(w http.ResponseWriter, r *http.Request) {
	p, ok := h.principal(w, r)
	if !ok {
		return
	}
	req, err := httpx.DecodeJSONStrict[scanRequest](r)
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	code := strings.TrimSpace(req.Code)
	switch {
	case code == "":
		httpx.WriteError(w, r, h.log, httpx.InvalidFields(validation.FieldError{Field: "code", Rule: "required"}))
		return
	case utf8.RuneCountInString(code) > scanMaxChars:
		httpx.WriteError(w, r, h.log, httpx.InvalidFields(validation.FieldError{Field: "code", Rule: "max", Param: strconv.Itoa(scanMaxChars)}))
		return
	}
	out, err := h.passes.Scan(r.Context(), p, code)
	if err != nil {
		httpx.WriteError(w, r, h.log, err)
		return
	}
	response.OK(w, r, http.StatusOK, out)
}

// transitionPass reads the pass id before anything else; a malformed id is
// the same 404 as an unknown one.
func (h *Handler) transitionPass(move func(context.Context, authz.Principal, uuid.UUID) (AttendantPass, error)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		p, ok := h.principal(w, r)
		if !ok {
			return
		}
		id, err := uuid.Parse(r.PathValue("id"))
		if err != nil {
			httpx.WriteError(w, r, h.log, passNotFound())
			return
		}
		out, err := move(r.Context(), p, id)
		if err != nil {
			httpx.WriteError(w, r, h.log, err)
			return
		}
		response.OK(w, r, http.StatusOK, out)
	}
}
