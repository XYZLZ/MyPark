package payments

import (
	"slices"
	"strings"
)

// NotRefundableReason says why an admin refund of a payment is refused. The
// values match the NotRefundableReason enum in openapi.yaml.
type NotRefundableReason string

const (
	NotRefundableNotGateway      NotRefundableReason = "not_gateway"
	NotRefundableHistory         NotRefundableReason = "history"
	NotRefundablePending         NotRefundableReason = "pending"
	NotRefundableInProgress      NotRefundableReason = "refund_in_progress"
	NotRefundableAlreadyRefunded NotRefundableReason = "already_refunded"
	NotRefundableAlreadyReturned NotRefundableReason = "already_returned"
	NotRefundableNoOpenAlert     NotRefundableReason = "no_open_alert"
)

// HistoryPrefix marks seeded history rows, which have no gateway charge.
const HistoryPrefix = "hist:"

const kindParkingFee = "parking_fee"

// settleable maps the reason of an open refund_failed alert to the payment
// statuses an admin refund can settle it from. A refund of a failed payment
// is a refund of a late charge, so max_attempts covers both statuses.
var settleable = map[string][]string{
	"max_attempts":         {StatusSucceeded, StatusFailed},
	"duplicate_charge":     {StatusFailed},
	"orphan_charge":        {StatusFailed},
	"gateway_inconsistent": {StatusFailed},
}

// EligibilityInput is the state of a payment as the rules read it.
type EligibilityInput struct {
	Kind           string
	Status         string
	IdempotencyKey string
	ProviderRef    string
	// LiveRefund is "", "pending" or "succeeded".
	LiveRefund string
	// OpenAlertReasons are the details.reason values of the open refund_failed
	// alerts that name the payment.
	OpenAlertReasons []string
}

// Eligibility is the answer: Reason is empty when Eligible.
type Eligibility struct {
	Eligible bool
	Reason   NotRefundableReason
}

// RefundEligibility decides whether an admin may refund a payment. The first
// matching rule wins.
func RefundEligibility(in EligibilityInput) Eligibility {
	no := func(r NotRefundableReason) Eligibility { return Eligibility{Reason: r} }
	switch {
	case in.Kind == kindParkingFee:
		return no(NotRefundableNotGateway)
	case strings.HasPrefix(in.IdempotencyKey, HistoryPrefix), strings.HasPrefix(in.ProviderRef, HistoryPrefix):
		return no(NotRefundableHistory)
	case in.Status == StatusPending:
		return no(NotRefundablePending)
	case in.LiveRefund == "pending":
		return no(NotRefundableInProgress)
	case in.LiveRefund == "succeeded", in.Status == StatusRefunded:
		return no(NotRefundableAlreadyRefunded)
	case slices.Contains(in.OpenAlertReasons, "finalize_failed"):
		return no(NotRefundableAlreadyReturned)
	}
	for _, reason := range in.OpenAlertReasons {
		if slices.Contains(settleable[reason], in.Status) {
			return Eligibility{Eligible: true}
		}
	}
	return no(NotRefundableNoOpenAlert)
}
