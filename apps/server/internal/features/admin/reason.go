// Package admin holds the shared foundation of the admin actions: the reason
// rule, the role re-check and the pilot lot lookup (M4-6, M4-7, P10).
package admin

import (
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/apperr"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/authz"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/errcodes"
)

// Reason length bounds, in runes, after trimming.
const (
	ReasonMin = 3
	ReasonMax = 500
)

// ParseReason trims raw (Unicode space) and checks its length in runes. A
// failure is 422 admin.reason_required with details min and max.
func ParseReason(raw string) (string, error) {
	reason := strings.TrimFunc(raw, unicode.IsSpace)
	if n := utf8.RuneCountInString(reason); n < ReasonMin || n > ReasonMax {
		return "", apperr.Invalid(errcodes.AdminReasonRequired).
			WithDetails(map[string]any{"min": ReasonMin, "max": ReasonMax})
	}
	return reason, nil
}

// Require re-checks the admin role inside a service (design 13). The route
// policy already gates it; this keeps a service safe if it is reused.
func Require(p authz.Principal) error {
	if !p.Is(authz.RoleAdmin) {
		return apperr.Forbidden(errcodes.AuthForbidden)
	}
	return nil
}
