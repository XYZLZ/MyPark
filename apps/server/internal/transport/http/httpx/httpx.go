// Package httpx holds the HTTP helpers every handler shares: strict JSON
// decoding, error-to-response mapping, PATCH nullability and path parsing.
package httpx

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"mime"
	"net/http"
	"strconv"

	"github.com/google/uuid"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/apperr"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/errcodes"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/validation"
	"github.com/XYZLZ/MyPark/apps/server/internal/transport/http/response"
)

// MaxBodyBytes caps request bodies at 64 KiB.
const MaxBodyBytes = 64 << 10

// readJSONBody checks the content type and reads the size-limited body.
func readJSONBody(r *http.Request) ([]byte, error) {
	mt, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || mt != "application/json" {
		return nil, apperr.New(apperr.KindUnsupportedMedia, errcodes.HTTPUnsupportedMediaType)
	}
	raw, err := io.ReadAll(http.MaxBytesReader(nil, r.Body, MaxBodyBytes))
	if err != nil {
		if _, ok := errors.AsType[*http.MaxBytesError](err); ok {
			return nil, apperr.New(apperr.KindTooLarge, errcodes.HTTPPayloadTooLarge)
		}
		return nil, apperr.New(apperr.KindBadRequest, errcodes.HTTPInvalidJSON).Wrap(err)
	}
	return raw, nil
}

// DecodeJSONStrict reads a JSON object body into T like DecodeJSON, but with
// the strict key rules of DecodeStrict: an unknown, duplicate or case-variant
// key is 422 validation.failed with an unknown_field entry. It does not
// validate; callers run Validate on the result.
func DecodeJSONStrict[T any](r *http.Request) (T, error) {
	var out T
	raw, err := readJSONBody(r)
	if err != nil {
		return out, err
	}
	err = DecodeStrict(raw, &out)
	return out, err
}

// DecodeJSON reads a JSON object body into T and validates it with v (skipped
// when v is nil). Failures are *apperr.Error: UnsupportedMedia for a
// non-JSON content type, TooLarge past MaxBodyBytes, BadRequest for an empty,
// null, non-object, malformed or trailing-garbage body, and Invalid
// (validation.failed, details.fields) for rule violations.
func DecodeJSON[T any](r *http.Request, v *validation.Validator) (T, error) {
	var out T

	raw, err := readJSONBody(r)
	if err != nil {
		return out, err
	}

	raw = bytes.TrimSpace(raw)
	if len(raw) == 0 || raw[0] != '{' {
		return out, apperr.New(apperr.KindBadRequest, errcodes.HTTPInvalidJSON)
	}

	dec := json.NewDecoder(bytes.NewReader(raw))
	if err := dec.Decode(&out); err != nil {
		return out, apperr.New(apperr.KindBadRequest, errcodes.HTTPInvalidJSON).Wrap(err)
	}
	if _, err := dec.Token(); !errors.Is(err, io.EOF) {
		return out, apperr.New(apperr.KindBadRequest, errcodes.HTTPInvalidJSON)
	}

	if v != nil {
		if err := Validate(v, out); err != nil {
			return out, err
		}
	}
	return out, nil
}

// Validate runs v on s and maps a failure to a 422 validation.failed apperr
// whose details list the failed fields. Handlers that normalize a decoded
// body before validating it call this after DecodeJSON[T](r, nil).
func Validate(v *validation.Validator, s any) error { return mapValidation(v.Struct(s)) }

// ValidateCtx is Validate for rules that need the context, such as the ones
// reading the business time (validation.WithNow).
func ValidateCtx(ctx context.Context, v *validation.Validator, s any) error {
	return mapValidation(v.StructCtx(ctx, s))
}

func mapValidation(err error) error {
	if err == nil {
		return nil
	}
	if verr, ok := errors.AsType[*validation.Error](err); ok {
		return apperr.Invalid(errcodes.ValidationFailed).
			WithDetails(map[string]any{"fields": verr.Fields}).Wrap(verr)
	}
	return err
}

// WriteError writes err as the standard error envelope. Unknown errors, and
// KindInternal ones, become 500 internal.unexpected; their cause is logged and
// never sent to the client.
func WriteError(w http.ResponseWriter, r *http.Request, log *slog.Logger, err error) {
	ae, ok := errors.AsType[*apperr.Error](err)
	if !ok {
		ae = apperr.New(apperr.KindInternal, errcodes.InternalUnexpected).Wrap(err)
	}
	status, msg := statusOf(ae.Kind)
	if status == http.StatusInternalServerError {
		log.ErrorContext(r.Context(), "http: internal error",
			"code", string(ae.Code), "err", err)
		ae = apperr.New(apperr.KindInternal, errcodes.InternalUnexpected)
	}
	if secs, ok := ae.Details["retry_after_seconds"].(int); ok && ae.Kind == apperr.KindRateLimited {
		w.Header().Set("Retry-After", strconv.Itoa(secs))
	}
	response.Error(w, r, status, ae.Code, msg, ae.Details)
}

// statusOf maps a Kind to its HTTP status and fixed English debug message.
func statusOf(k apperr.Kind) (int, string) {
	switch k {
	case apperr.KindBadRequest:
		return http.StatusBadRequest, "malformed request"
	case apperr.KindUnauthenticated:
		return http.StatusUnauthorized, "authentication required"
	case apperr.KindPaymentRequired:
		return http.StatusPaymentRequired, "payment required"
	case apperr.KindForbidden:
		return http.StatusForbidden, "forbidden"
	case apperr.KindNotFound:
		return http.StatusNotFound, "not found"
	case apperr.KindConflict:
		return http.StatusConflict, "conflict"
	case apperr.KindTooLarge:
		return http.StatusRequestEntityTooLarge, "request body too large"
	case apperr.KindUnsupportedMedia:
		return http.StatusUnsupportedMediaType, "unsupported media type"
	case apperr.KindInvalid:
		return http.StatusUnprocessableEntity, "request validation failed"
	case apperr.KindRateLimited:
		return http.StatusTooManyRequests, "too many requests"
	default:
		return http.StatusInternalServerError, "internal error"
	}
}

// Nullable distinguishes an absent JSON field (Set false) from an explicit
// null (Set and Null true) and a value (Set true, Value filled), for PATCH.
type Nullable[T any] struct {
	Set   bool
	Null  bool
	Value T
}

// UnmarshalJSON implements json.Unmarshaler. It is only called when the field
// is present in the document.
func (n *Nullable[T]) UnmarshalJSON(b []byte) error {
	n.Set = true
	if bytes.Equal(bytes.TrimSpace(b), []byte("null")) {
		n.Null = true
		var zero T
		n.Value = zero
		return nil
	}
	n.Null = false
	return json.Unmarshal(b, &n.Value)
}

// PathUUID parses the named path value as a canonical 36-character UUID.
func PathUUID(r *http.Request, name string) (uuid.UUID, bool) {
	s := r.PathValue(name)
	if len(s) != 36 {
		return uuid.UUID{}, false
	}
	id, err := uuid.Parse(s)
	if err != nil {
		return uuid.UUID{}, false
	}
	return id, true
}
