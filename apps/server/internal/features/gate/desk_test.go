package gate_test

import (
	"testing"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/apperr"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/authz"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/errcodes"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/gate"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/validation"
)

func TestGroupCode(t *testing.T) {
	tests := []struct{ in, want string }{
		{"ABCDEFGHJKMNPQRS", "ABCD-EFGH-JKMN-PQRS"},
		{"ABCD-EFGH-JKMN-PQRS", "ABCD-EFGH-JKMN-PQRS"},
		{"ABC", "ABC"},
		{"", ""},
	}
	for _, tc := range tests {
		if got := gate.GroupCode(tc.in); got != tc.want {
			t.Errorf("GroupCode(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
}

// The checks run before any transaction, so an Admin with no dependencies
// answers them: the order is reason, plate, delivery, email, locale.
func TestAdmitAtDesk_ValidationOrder(t *testing.T) {
	var a gate.Admin
	admin := authz.Principal{UserID: 1, Role: authz.RoleAdmin}
	ok := gate.DeskAdmitInput{Plate: "A123456", Delivery: "print", Reason: "Walk-in at the desk"}
	tests := []struct {
		name        string
		in          func(in gate.DeskAdmitInput) gate.DeskAdmitInput
		code        errcodes.Code
		field, rule string
	}{
		{"reason before plate", func(in gate.DeskAdmitInput) gate.DeskAdmitInput { in.Reason, in.Plate = "no", "!"; return in }, errcodes.AdminReasonRequired, "", ""},
		{"plate before delivery", func(in gate.DeskAdmitInput) gate.DeskAdmitInput { in.Plate, in.Delivery = "!", "fax"; return in }, errcodes.ValidationFailed, "plate", "plate"},
		{"delivery before email", func(in gate.DeskAdmitInput) gate.DeskAdmitInput { in.Delivery, in.Email = "fax", "bad"; return in }, errcodes.ValidationFailed, "delivery", "oneof"},
		{"email required", func(in gate.DeskAdmitInput) gate.DeskAdmitInput { in.Delivery = "email"; return in }, errcodes.ValidationFailed, "email", "required"},
		{"email format", func(in gate.DeskAdmitInput) gate.DeskAdmitInput { in.Delivery, in.Email = "email", "bad"; return in }, errcodes.ValidationFailed, "email", "email"},
		{"locale", func(in gate.DeskAdmitInput) gate.DeskAdmitInput { in.Locale = "fr"; return in }, errcodes.ValidationFailed, "locale", "oneof"},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			_, err := a.AdmitAtDesk(t.Context(), admin, 1, tc.in(ok))
			ae, isApp := err.(*apperr.Error)
			if !isApp || ae.Kind != apperr.KindInvalid || ae.Code != tc.code {
				t.Fatalf("err = %v, want invalid %s", err, tc.code)
			}
			if tc.field == "" {
				return
			}
			fields, _ := ae.Details["fields"].([]validation.FieldError)
			if len(fields) != 1 || fields[0].Field != tc.field || fields[0].Rule != tc.rule {
				t.Errorf("fields = %+v, want %s %s", fields, tc.field, tc.rule)
			}
		})
	}
}

func TestAdmitAtDesk_RequiresAdmin(t *testing.T) {
	var a gate.Admin
	_, err := a.AdmitAtDesk(t.Context(), authz.Principal{Role: authz.RoleDriver}, 1, gate.DeskAdmitInput{})
	if ae, ok := err.(*apperr.Error); !ok || ae.Kind != apperr.KindForbidden {
		t.Fatalf("err = %v, want forbidden", err)
	}
}
