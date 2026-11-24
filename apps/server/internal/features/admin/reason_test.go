package admin_test

import (
	"regexp"
	"strings"
	"testing"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/apperr"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/authz"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/errcodes"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/admin"
)

func TestParseReason(t *testing.T) {
	tests := []struct {
		name, in, want string
		invalid        bool
	}{
		{"two runes after trim", "  ok ", "", true},
		{"three runes", "abc", "abc", false},
		{"trims unicode space", "\u00a0 abc \u2003", "abc", false},
		{"500 multibyte runes", strings.Repeat("ñ", 500), strings.Repeat("ñ", 500), false},
		{"501 runes", strings.Repeat("ñ", 501), "", true},
		{"whitespace only", "\n\t", "", true},
		{"empty", "", "", true},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			got, err := admin.ParseReason(tc.in)
			if !tc.invalid {
				if err != nil || got != tc.want {
					t.Fatalf("got %q, %v; want %q", got, err, tc.want)
				}
				return
			}
			ae, ok := err.(*apperr.Error)
			if !ok || ae.Kind != apperr.KindInvalid || ae.Code != errcodes.AdminReasonRequired {
				t.Fatalf("err = %v, want invalid admin.reason_required", err)
			}
			if ae.Details["min"] != 3 || ae.Details["max"] != 500 {
				t.Errorf("details = %v, want min 3 max 500", ae.Details)
			}
		})
	}
}

func TestRequire(t *testing.T) {
	err := admin.Require(authz.Principal{Role: authz.RoleDriver})
	ae, ok := err.(*apperr.Error)
	if !ok || ae.Kind != apperr.KindForbidden || ae.Code != errcodes.AuthForbidden {
		t.Fatalf("driver: err = %v, want forbidden auth.forbidden", err)
	}
	if err := admin.Require(authz.Principal{Role: authz.RoleAdmin}); err != nil {
		t.Fatalf("admin: err = %v", err)
	}
}

func TestQueryHash(t *testing.T) {
	const in = "Maria.Perez@Example.com"
	h := admin.QueryHash(in)
	if !regexp.MustCompile(`^[0-9a-f]{12}$`).MatchString(h) {
		t.Fatalf("hash = %q, want 12 lowercase hex", h)
	}
	if h != admin.QueryHash(in) {
		t.Error("hash is not stable")
	}
	if h == admin.QueryHash("other") {
		t.Error("different inputs share a hash")
	}
	if strings.Contains(strings.ToLower(h), strings.ToLower(in)) {
		t.Error("hash contains the input")
	}
}
