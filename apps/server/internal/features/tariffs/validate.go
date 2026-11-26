package tariffs

import (
	"strconv"
	"time"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/apperr"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/errcodes"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/validation"
)

// Bounds of the tariff and policy forms (plan C6, U3). Each bound is one
// constant; openapi.yaml and the zod schemas mirror them.
const (
	MaxMoneyCents          = 10_000_000 // RD$100 000
	MinReservationFeeCents = 100
	MaxExitGraceMin        = 120
	MinPostPaymentExitMin  = 1
	MaxPostPaymentExitMin  = 120

	MaxReservablePctCap   = 100
	MinBookingHorizonDays = 1
	MaxBookingHorizonDays = 30
	MinArrivalMin         = 5 // arrival grace and early arrival
	MaxArrivalMin         = 60
	ArrivalStepMin        = 5
	MinPaymentTimeoutMin  = 1
	MaxPaymentTimeoutMin  = 30
	FixedMaxActivePerUser = 1 // Phase 1 (M3B-48)
	FixedSlotMin          = 5 // Phase 1 (M3B-48)
	MinNoShowThreshold    = 1
	MaxNoShowThreshold    = 10
	MinNoShowDays         = 1 // window and block days
	MaxNoShowDays         = 90
)

// PolicyValues are the editable values of one reservation policy version.
type PolicyValues struct {
	MaxReservablePct   int
	BookingHorizonDays int
	ArrivalGraceMin    int
	EarlyArrivalMin    int
	PaymentTimeoutMin  int
	MaxActivePerUser   int
	SlotMin            int
	NoShowThreshold    int
	NoShowWindowDays   int
	NoShowBlockDays    int
}

// CheckPolicy returns every rule the policy breaks, one error per field, in a
// fixed field order. Fields use the JSON names of the contract. It is the one
// validator shared by the admin form and the reservation create path (M4-18).
func CheckPolicy(p PolicyValues) []validation.FieldError {
	var out []validation.FieldError
	add := func(fe *validation.FieldError) {
		if fe != nil {
			out = append(out, *fe)
		}
	}
	add(rangeError("max_reservable_pct", int64(p.MaxReservablePct), 0, MaxReservablePctCap))
	add(rangeError("booking_horizon_days", int64(p.BookingHorizonDays), MinBookingHorizonDays, MaxBookingHorizonDays))
	add(stepError("arrival_grace_min", int64(p.ArrivalGraceMin), MinArrivalMin, MaxArrivalMin, ArrivalStepMin))
	add(stepError("early_arrival_min", int64(p.EarlyArrivalMin), MinArrivalMin, MaxArrivalMin, ArrivalStepMin))
	add(rangeError("payment_timeout_min", int64(p.PaymentTimeoutMin), MinPaymentTimeoutMin, MaxPaymentTimeoutMin))
	if p.MaxActivePerUser != FixedMaxActivePerUser {
		add(&validation.FieldError{Field: "max_active_per_user", Rule: "oneof", Param: strconv.Itoa(FixedMaxActivePerUser)})
	}
	if p.SlotMin != FixedSlotMin {
		add(&validation.FieldError{Field: "slot_min", Rule: "oneof", Param: strconv.Itoa(FixedSlotMin)})
	}
	add(rangeError("noshow_block_threshold", int64(p.NoShowThreshold), MinNoShowThreshold, MaxNoShowThreshold))
	add(rangeError("noshow_window_days", int64(p.NoShowWindowDays), MinNoShowDays, MaxNoShowDays))
	add(rangeError("noshow_block_days", int64(p.NoShowBlockDays), MinNoShowDays, MaxNoShowDays))
	return out
}

// CheckTariff returns every rule the tariff breaks, one error per field, in a
// fixed field order, with the JSON names of the contract.
func CheckTariff(t Tariff) []validation.FieldError {
	var out []validation.FieldError
	add := func(fe *validation.FieldError) {
		if fe != nil {
			out = append(out, *fe)
		}
	}
	add(rangeError("first_hour_cents", t.FirstHour, 0, MaxMoneyCents))
	add(rangeError("additional_hour_cents", t.AdditionalHour, 0, MaxMoneyCents))
	fe := rangeError("daily_cap_cents", t.DailyCap, 0, MaxMoneyCents)
	if fe == nil && t.DailyCap < t.FirstHour {
		fe = &validation.FieldError{Field: "daily_cap_cents", Rule: "gte_field", Param: "first_hour_cents"}
	}
	add(fe)
	add(rangeError("lost_ticket_cents", t.LostTicket, 0, MaxMoneyCents))
	add(rangeError("reservation_fee_cents", t.ReservationFee, MinReservationFeeCents, MaxMoneyCents))
	add(rangeError("exit_grace_minutes", int64(t.ExitGrace/time.Minute), 0, MaxExitGraceMin))
	add(rangeError("post_payment_exit_minutes", int64(t.PostPaymentExit/time.Minute), MinPostPaymentExitMin, MaxPostPaymentExitMin))
	return out
}

// FieldsError is a 422 validation.failed with details.fields, or nil when f is
// empty.
func FieldsError(f []validation.FieldError) error {
	if len(f) == 0 {
		return nil
	}
	return apperr.Invalid(errcodes.ValidationFailed).
		WithDetails(map[string]any{"fields": f}).Wrap(&validation.Error{Fields: f})
}

// rangeError reports min or max for v, or nil when v is in range.
func rangeError(field string, v, lo, hi int64) *validation.FieldError {
	switch {
	case v < lo:
		return &validation.FieldError{Field: field, Rule: "min", Param: strconv.FormatInt(lo, 10)}
	case v > hi:
		return &validation.FieldError{Field: field, Rule: "max", Param: strconv.FormatInt(hi, 10)}
	}
	return nil
}

// stepError is rangeError plus the multiple_of rule.
func stepError(field string, v, lo, hi, step int64) *validation.FieldError {
	if fe := rangeError(field, v, lo, hi); fe != nil {
		return fe
	}
	if v%step != 0 {
		return &validation.FieldError{Field: field, Rule: "multiple_of", Param: strconv.FormatInt(step, 10)}
	}
	return nil
}
