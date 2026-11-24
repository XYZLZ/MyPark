package lots_test

import (
	"errors"
	"testing"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/apperr"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/lots"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/validation"
)

// week returns a valid 7-day schedule, 08:00-18:00, with sunday closed.
func week() lots.Weekly {
	w := lots.Weekly{}
	for _, d := range []string{"mon", "tue", "wed", "thu", "fri", "sat"} {
		w[d] = lots.DayHours{Open: "08:00", Close: "18:00"}
	}
	w["sun"] = lots.DayHours{Closed: true}
	return w
}

func with(w lots.Weekly, mutate func(lots.Weekly)) *lots.Weekly {
	mutate(w)
	return &w
}

func TestValidateOpeningHours(t *testing.T) {
	ok := week()
	six := week()
	delete(six, "sun")
	tests := []struct {
		name string
		in   lots.OpeningHours
		want []validation.FieldError // nil: valid
	}{
		{"always open only", lots.OpeningHours{AlwaysOpen: true}, nil},
		{"weekly schedule", lots.OpeningHours{Weekly: &ok}, nil},
		{"always open with weekly", lots.OpeningHours{AlwaysOpen: true, Weekly: &ok},
			[]validation.FieldError{{Field: "opening_hours.weekly", Rule: "excluded_unless"}}},
		{"no schedule", lots.OpeningHours{},
			[]validation.FieldError{{Field: "opening_hours.weekly", Rule: "required"}}},
		{"six days", lots.OpeningHours{Weekly: &six},
			[]validation.FieldError{{Field: "opening_hours.weekly.sun", Rule: "required"}}},
		{"unpadded open", lots.OpeningHours{Weekly: with(week(), func(w lots.Weekly) { w["mon"] = lots.DayHours{Open: "7:00", Close: "18:00"} })},
			[]validation.FieldError{{Field: "opening_hours.weekly.mon.open", Rule: "pattern"}}},
		{"close before open", lots.OpeningHours{Weekly: with(week(), func(w lots.Weekly) { w["tue"] = lots.DayHours{Open: "08:00", Close: "07:00"} })},
			[]validation.FieldError{{Field: "opening_hours.weekly.tue.close", Rule: "after", Param: "open"}}},
		{"close equals open", lots.OpeningHours{Weekly: with(week(), func(w lots.Weekly) { w["tue"] = lots.DayHours{Open: "08:00", Close: "08:00"} })},
			[]validation.FieldError{{Field: "opening_hours.weekly.tue.close", Rule: "after", Param: "open"}}},
		{"close at 24:00", lots.OpeningHours{Weekly: with(week(), func(w lots.Weekly) { w["wed"] = lots.DayHours{Open: "00:00", Close: "24:00"} })}, nil},
		{"open at 24:00", lots.OpeningHours{Weekly: with(week(), func(w lots.Weekly) { w["wed"] = lots.DayHours{Open: "24:00", Close: "24:00"} })},
			[]validation.FieldError{{Field: "opening_hours.weekly.wed.open", Rule: "pattern"}}},
		{"missing times", lots.OpeningHours{Weekly: with(week(), func(w lots.Weekly) { w["thu"] = lots.DayHours{} })},
			[]validation.FieldError{
				{Field: "opening_hours.weekly.thu.open", Rule: "required"},
				{Field: "opening_hours.weekly.thu.close", Rule: "required"},
			}},
		{"closed with times", lots.OpeningHours{Weekly: with(week(), func(w lots.Weekly) { w["fri"] = lots.DayHours{Closed: true, Open: "08:00", Close: "18:00"} })},
			[]validation.FieldError{{Field: "opening_hours.weekly.fri", Rule: "oneof"}}},
		{"unknown day", lots.OpeningHours{Weekly: with(week(), func(w lots.Weekly) { w["xyz"] = lots.DayHours{Closed: true} })},
			[]validation.FieldError{{Field: "opening_hours.weekly.xyz", Rule: "unknown_field"}}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			err := lots.ValidateOpeningHours(tt.in)
			if tt.want == nil {
				if err != nil {
					t.Fatalf("err = %v, want nil", err)
				}
				return
			}
			ae, ok := errors.AsType[*apperr.Error](err)
			if !ok {
				t.Fatalf("err = %v, want *apperr.Error", err)
			}
			if ae.Code != "validation.failed" {
				t.Fatalf("code = %s", ae.Code)
			}
			got, _ := ae.Details["fields"].([]validation.FieldError)
			if len(got) != len(tt.want) {
				t.Fatalf("fields = %+v, want %+v", got, tt.want)
			}
			for i := range got {
				if got[i] != tt.want[i] {
					t.Errorf("field %d = %+v, want %+v", i, got[i], tt.want[i])
				}
			}
		})
	}
}
