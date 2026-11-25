package tariffs_test

import (
	"errors"
	"slices"
	"testing"
	"time"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/apperr"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/errcodes"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/tariffs"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/validation"
)

func seedPolicy() tariffs.PolicyValues {
	return tariffs.PolicyValues{
		MaxReservablePct: 30, BookingHorizonDays: 7, ArrivalGraceMin: 20, EarlyArrivalMin: 15,
		PaymentTimeoutMin: 10, MaxActivePerUser: 1, SlotMin: 5, NoShowThreshold: 3,
		NoShowWindowDays: 30, NoShowBlockDays: 7,
	}
}

func fe(field, rule, param string) validation.FieldError {
	return validation.FieldError{Field: field, Rule: rule, Param: param}
}

func TestCheckPolicy(t *testing.T) {
	if got := tariffs.CheckPolicy(seedPolicy()); len(got) != 0 {
		t.Fatalf("seed policy: %v", got)
	}
	for name, tc := range map[string]struct {
		mut  func(*tariffs.PolicyValues)
		want []validation.FieldError
	}{
		"max active":    {func(p *tariffs.PolicyValues) { p.MaxActivePerUser = 2 }, []validation.FieldError{fe("max_active_per_user", "oneof", "1")}},
		"slot":          {func(p *tariffs.PolicyValues) { p.SlotMin = 10 }, []validation.FieldError{fe("slot_min", "oneof", "5")}},
		"early step":    {func(p *tariffs.PolicyValues) { p.EarlyArrivalMin = 12 }, []validation.FieldError{fe("early_arrival_min", "multiple_of", "5")}},
		"grace step":    {func(p *tariffs.PolicyValues) { p.ArrivalGraceMin = 22 }, []validation.FieldError{fe("arrival_grace_min", "multiple_of", "5")}},
		"early max":     {func(p *tariffs.PolicyValues) { p.EarlyArrivalMin = 65 }, []validation.FieldError{fe("early_arrival_min", "max", "60")}},
		"horizon min":   {func(p *tariffs.PolicyValues) { p.BookingHorizonDays = 0 }, []validation.FieldError{fe("booking_horizon_days", "min", "1")}},
		"horizon max":   {func(p *tariffs.PolicyValues) { p.BookingHorizonDays = 31 }, []validation.FieldError{fe("booking_horizon_days", "max", "30")}},
		"pct max":       {func(p *tariffs.PolicyValues) { p.MaxReservablePct = 101 }, []validation.FieldError{fe("max_reservable_pct", "max", "100")}},
		"threshold min": {func(p *tariffs.PolicyValues) { p.NoShowThreshold = 0 }, []validation.FieldError{fe("noshow_block_threshold", "min", "1")}},
		"two, fixed order": {func(p *tariffs.PolicyValues) { p.SlotMin = 10; p.BookingHorizonDays = 0 },
			[]validation.FieldError{fe("booking_horizon_days", "min", "1"), fe("slot_min", "oneof", "5")}},
	} {
		p := seedPolicy()
		tc.mut(&p)
		if got := tariffs.CheckPolicy(p); !slices.Equal(got, tc.want) {
			t.Errorf("%s: got %v, want %v", name, got, tc.want)
		}
	}
}

func TestCheckTariff(t *testing.T) {
	if got := tariffs.CheckTariff(tariffs.DefaultTariff()); len(got) != 0 {
		t.Fatalf("default tariff: %v", got)
	}
	for name, tc := range map[string]struct {
		mut  func(*tariffs.Tariff)
		want []validation.FieldError
	}{
		"fee zero":     {func(x *tariffs.Tariff) { x.ReservationFee = 0 }, []validation.FieldError{fe("reservation_fee_cents", "min", "100")}},
		"cap below":    {func(x *tariffs.Tariff) { x.DailyCap = x.FirstHour - 1 }, []validation.FieldError{fe("daily_cap_cents", "gte_field", "first_hour_cents")}},
		"cap equal ok": {func(x *tariffs.Tariff) { x.DailyCap = x.FirstHour }, nil},
		"first max (F22)": {func(x *tariffs.Tariff) { x.FirstHour = 10_000_001 },
			[]validation.FieldError{fe("first_hour_cents", "max", "10000000"), fe("daily_cap_cents", "gte_field", "first_hour_cents")}},
		"negative":  {func(x *tariffs.Tariff) { x.AdditionalHour = -1 }, []validation.FieldError{fe("additional_hour_cents", "min", "0")}},
		"grace max": {func(x *tariffs.Tariff) { x.ExitGrace = 121 * time.Minute }, []validation.FieldError{fe("exit_grace_minutes", "max", "120")}},
		"post min":  {func(x *tariffs.Tariff) { x.PostPaymentExit = 0 }, []validation.FieldError{fe("post_payment_exit_minutes", "min", "1")}},
	} {
		x := tariffs.DefaultTariff()
		tc.mut(&x)
		if got := tariffs.CheckTariff(x); !slices.Equal(got, tc.want) {
			t.Errorf("%s: got %v, want %v", name, got, tc.want)
		}
	}
}

func TestFieldsError(t *testing.T) {
	if err := tariffs.FieldsError(nil); err != nil {
		t.Fatalf("empty: %v", err)
	}
	fields := []validation.FieldError{fe("slot_min", "oneof", "5")}
	ae, ok := errors.AsType[*apperr.Error](tariffs.FieldsError(fields))
	if !ok || ae.Code != errcodes.ValidationFailed || ae.Kind != apperr.KindInvalid {
		t.Fatalf("err = %+v", ae)
	}
	if got, _ := ae.Details["fields"].([]validation.FieldError); !slices.Equal(got, fields) {
		t.Errorf("details = %v", ae.Details)
	}
}
