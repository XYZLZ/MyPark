package payments

import "testing"

func TestRefundEligibility(t *testing.T) {
	const fee = "reservation_fee"
	cases := []struct {
		name string
		in   EligibilityInput
		want Eligibility
	}{
		{"parking fee is not gateway", EligibilityInput{Kind: "parking_fee", Status: StatusSucceeded, OpenAlertReasons: []string{"max_attempts"}}, Eligibility{Reason: NotRefundableNotGateway}},
		{"history by idempotency key", EligibilityInput{Kind: fee, Status: StatusSucceeded, IdempotencyKey: "hist:fee:7", OpenAlertReasons: []string{"max_attempts"}}, Eligibility{Reason: NotRefundableHistory}},
		{"history by provider ref", EligibilityInput{Kind: fee, Status: StatusSucceeded, IdempotencyKey: "k1", ProviderRef: "hist:7", OpenAlertReasons: []string{"max_attempts"}}, Eligibility{Reason: NotRefundableHistory}},
		{"pending", EligibilityInput{Kind: fee, Status: StatusPending, OpenAlertReasons: []string{"apply_failed"}}, Eligibility{Reason: NotRefundablePending}},
		{"live refund pending", EligibilityInput{Kind: fee, Status: StatusSucceeded, LiveRefund: "pending", OpenAlertReasons: []string{"max_attempts"}}, Eligibility{Reason: NotRefundableInProgress}},
		{"live refund succeeded", EligibilityInput{Kind: fee, Status: StatusSucceeded, LiveRefund: "succeeded", OpenAlertReasons: []string{"max_attempts"}}, Eligibility{Reason: NotRefundableAlreadyRefunded}},
		{"status refunded", EligibilityInput{Kind: fee, Status: StatusRefunded}, Eligibility{Reason: NotRefundableAlreadyRefunded}},
		{"finalize failed", EligibilityInput{Kind: fee, Status: StatusSucceeded, OpenAlertReasons: []string{"finalize_failed"}}, Eligibility{Reason: NotRefundableAlreadyReturned}},
		{"finalize failed beats max attempts", EligibilityInput{Kind: fee, Status: StatusSucceeded, OpenAlertReasons: []string{"max_attempts", "finalize_failed"}}, Eligibility{Reason: NotRefundableAlreadyReturned}},
		{"succeeded max attempts", EligibilityInput{Kind: fee, Status: StatusSucceeded, OpenAlertReasons: []string{"max_attempts"}}, Eligibility{Eligible: true}},
		{"failed max attempts (F4)", EligibilityInput{Kind: fee, Status: StatusFailed, OpenAlertReasons: []string{"max_attempts"}}, Eligibility{Eligible: true}},
		{"failed duplicate charge", EligibilityInput{Kind: fee, Status: StatusFailed, OpenAlertReasons: []string{"duplicate_charge"}}, Eligibility{Eligible: true}},
		{"failed orphan charge", EligibilityInput{Kind: fee, Status: StatusFailed, OpenAlertReasons: []string{"orphan_charge"}}, Eligibility{Eligible: true}},
		{"failed gateway inconsistent", EligibilityInput{Kind: fee, Status: StatusFailed, OpenAlertReasons: []string{"gateway_inconsistent"}}, Eligibility{Eligible: true}},
		{"succeeded duplicate charge", EligibilityInput{Kind: fee, Status: StatusSucceeded, OpenAlertReasons: []string{"duplicate_charge"}}, Eligibility{Reason: NotRefundableNoOpenAlert}},
		{"succeeded no alerts", EligibilityInput{Kind: fee, Status: StatusSucceeded}, Eligibility{Reason: NotRefundableNoOpenAlert}},
		{"failed no alerts", EligibilityInput{Kind: fee, Status: StatusFailed}, Eligibility{Reason: NotRefundableNoOpenAlert}},
		{"unknown alert reason", EligibilityInput{Kind: fee, Status: StatusFailed, OpenAlertReasons: []string{"apply_failed"}}, Eligibility{Reason: NotRefundableNoOpenAlert}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := RefundEligibility(tc.in); got != tc.want {
				t.Fatalf("RefundEligibility(%+v) = %+v, want %+v", tc.in, got, tc.want)
			}
		})
	}
}
