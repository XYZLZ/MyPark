package validation_test

import (
	"errors"
	"testing"
	"time"

	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/validation"
)

type createVehicle struct {
	Plate string `json:"plate" validate:"required"`
	Seats int    `json:"seats,omitempty" validate:"min=1"`
	Owner owner  `json:"owner"`
}

type owner struct {
	Email string `json:"email" validate:"required,email"`
}

func TestStruct_ReportsJSONFieldNames(t *testing.T) {
	err := validation.New().Struct(createVehicle{Seats: 0, Owner: owner{Email: "nope"}})

	verr, ok := errors.AsType[*validation.Error](err)
	if !ok {
		t.Fatalf("err = %T %v, want *validation.Error", err, err)
	}
	want := []validation.FieldError{
		{Field: "plate", Rule: "required", Param: ""},
		{Field: "seats", Rule: "min", Param: "1"},
		{Field: "owner.email", Rule: "email", Param: ""},
	}
	if len(verr.Fields) != len(want) {
		t.Fatalf("Fields = %+v, want %+v", verr.Fields, want)
	}
	for i := range want {
		if verr.Fields[i] != want[i] {
			t.Errorf("Fields[%d] = %+v, want %+v", i, verr.Fields[i], want[i])
		}
	}
	if verr.Error() == "" {
		t.Error("Error() is empty")
	}
}

func TestStruct_ValidPasses(t *testing.T) {
	err := validation.New().Struct(createVehicle{Plate: "A123456", Seats: 4, Owner: owner{Email: "a@b.do"}})
	if err != nil {
		t.Fatalf("err = %v, want nil", err)
	}
}

func TestStruct_NonStructIsNotAValidationError(t *testing.T) {
	err := validation.New().Struct(42)
	if err == nil {
		t.Fatal("err = nil, want an error for a non-struct value")
	}
	if _, ok := errors.AsType[*validation.Error](err); ok {
		t.Fatalf("non-struct input reported as field errors: %v", err)
	}
}

func TestValidator_PasswordCommonTag(t *testing.T) {
	type dto struct {
		P string `json:"password" validate:"required,min=10,max=128,password_common"`
	}
	err := validation.New().Struct(dto{P: "1234567890"})
	verr, ok := errors.AsType[*validation.Error](err)
	if !ok || len(verr.Fields) != 1 || verr.Fields[0].Rule != "password_common" {
		t.Fatalf("err = %v; want single password_common failure", err)
	}
	if err := validation.New().Struct(dto{P: "Zx9!kelp-orbit"}); err != nil {
		t.Fatalf("strong password rejected: %v", err)
	}
}

func TestValidator_PhoneTagMatchesDBCheck(t *testing.T) {
	type dto struct {
		P string `json:"phone" validate:"omitempty,phone"`
	}
	for phone, valid := range map[string]bool{
		"": true, "+18095551234": true, "+1234567": true, "+123456789012345": true,
		"+0123456789": false, "+123456": false, "+1234567890123456": false,
		"18095551234": false, "+1 809 555 1234": false, " +18095551234": false,
	} {
		err := validation.New().Struct(dto{P: phone})
		if (err == nil) != valid {
			t.Errorf("phone %q: err = %v, want valid=%v", phone, err, valid)
		}
	}
}

func TestLuhn(t *testing.T) {
	for number, want := range map[string]bool{
		"4242424242424242": true, "4242424242424241": false, "": false, "42 42": false, "0": true,
	} {
		if got := validation.Luhn(number); got != want {
			t.Errorf("Luhn(%q) = %v, want %v", number, got, want)
		}
	}
}

func TestCardExpiryValid_LotTimeZone(t *testing.T) {
	// 03:00Z on Dec 1 is still Nov 30 in Santo Domingo.
	if !validation.CardExpiryValid(11, 2026, time.Date(2026, 12, 1, 3, 0, 0, 0, time.UTC)) {
		t.Error("11/2026 rejected on Nov 30 local time")
	}
	if validation.CardExpiryValid(11, 2026, time.Date(2026, 12, 1, 4, 0, 0, 0, time.UTC)) {
		t.Error("11/2026 accepted on Dec 1 local time")
	}
}

func TestValidator_AfterTag(t *testing.T) {
	type hours struct {
		Open  string `json:"open"`
		Close string `json:"close" validate:"after=Open"`
	}
	type span struct {
		From time.Time `json:"from"`
		To   time.Time `json:"to" validate:"after=From"`
	}
	t0 := time.Date(2026, 11, 24, 8, 0, 0, 0, time.UTC)
	for name, tc := range map[string]struct {
		v     any
		valid bool
	}{
		"hours after":  {hours{"08:00", "18:00"}, true},
		"hours equal":  {hours{"08:00", "08:00"}, false},
		"hours before": {hours{"18:00", "08:00"}, false},
		"time after":   {span{t0, t0.Add(time.Hour)}, true},
		"time equal":   {span{t0, t0}, false},
		"time before":  {span{t0, t0.Add(-time.Hour)}, false},
	} {
		err := validation.New().Struct(tc.v)
		if (err == nil) != tc.valid {
			t.Errorf("%s: err = %v, want valid=%v", name, err, tc.valid)
		}
		if err != nil {
			verr, ok := errors.AsType[*validation.Error](err)
			if !ok || verr.Fields[0].Rule != "after" {
				t.Errorf("%s: fields = %+v, want rule after", name, verr)
			}
		}
	}
}

func TestValidator_MultipleOfAndGteField(t *testing.T) {
	type form struct {
		First int `json:"first"`
		Cap   int `json:"cap" validate:"gte_field=First"`
		Grace int `json:"grace" validate:"multiple_of=5"`
	}
	for name, tc := range map[string]struct {
		v    form
		rule string
	}{
		"valid":          {form{100, 300, 15}, ""},
		"cap equal":      {form{100, 100, 0}, ""},
		"cap below":      {form{100, 99, 10}, "gte_field"},
		"grace off step": {form{100, 300, 7}, "multiple_of"},
	} {
		err := validation.New().Struct(tc.v)
		if (err == nil) != (tc.rule == "") {
			t.Errorf("%s: err = %v, want rule %q", name, err, tc.rule)
			continue
		}
		if err != nil {
			verr, ok := errors.AsType[*validation.Error](err)
			if !ok || verr.Fields[0].Rule != tc.rule {
				t.Errorf("%s: fields = %+v, want rule %s", name, verr, tc.rule)
			}
		}
	}
}

// A rule that names another field reports that field by its JSON name, so a
// client can map the error onto its own form input.
func TestValidator_FieldParamUsesJSONName(t *testing.T) {
	type inner struct {
		FirstHour int `json:"first_hour_cents"`
		Cap       int `json:"daily_cap_cents" validate:"gte_field=FirstHour"`
	}
	type outer struct {
		Tariff inner `json:"tariff"`
	}
	for name, v := range map[string]any{
		"flat":   inner{FirstHour: 100, Cap: 99},
		"nested": outer{Tariff: inner{FirstHour: 100, Cap: 99}},
		"ptr":    &inner{FirstHour: 100, Cap: 99},
	} {
		err := validation.New().Struct(v)
		verr, ok := errors.AsType[*validation.Error](err)
		if !ok || len(verr.Fields) != 1 {
			t.Fatalf("%s: err = %v", name, err)
		}
		if got := verr.Fields[0].Param; got != "first_hour_cents" {
			t.Errorf("%s: param = %q, want first_hour_cents", name, got)
		}
	}
}
