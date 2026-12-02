package errcodes_test

import (
	"regexp"
	"slices"
	"testing"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/errcodes"
)

func TestAll_SortedAndComplete(t *testing.T) {
	want := []errcodes.Code{
		"account.deletion_blocked",
		"admin.reason_required",
		"alert.already_resolved",
		"alert.not_found",
		"analytics.range_invalid",
		"arrival_exception.exists",
		"arrival_exception.not_eligible",
		"attendant.not_found",
		"attendant.place_unavailable",
		"auth.account_suspended",
		"auth.code_invalid",
		"auth.email_not_verified",
		"auth.forbidden",
		"auth.invalid_credentials",
		"auth.password_incorrect",
		"auth.refresh_invalid",
		"auth.session_revoked",
		"auth.unauthenticated",
		"block.code_taken",
		"block.not_empty",
		"block.not_found",
		"block.retired",
		"card.not_found",
		"card.uid_taken",
		"device.event_conflict",
		"device.event_not_allowed",
		"device.fleet_managed",
		"device.name_taken",
		"device.not_found",
		"device.revoked",
		"device.timestamp_out_of_window",
		"device.unauthenticated",
		"gate.amount_mismatch",
		"gate.credential_in_use",
		"gate.credential_invalid",
		"gate.duplicate_pass",
		"gate.exit_not_authorized",
		"gate.lot_closed",
		"gate.lot_full",
		"gate.lot_physically_full",
		"gate.nothing_due",
		"gate.payment_required",
		"gate.stay_unknown",
		"health.not_ready",
		"http.invalid_json",
		"http.method_not_allowed",
		"http.not_found",
		"http.payload_too_large",
		"http.unsupported_media_type",
		"idempotency.key_reused",
		"internal.unexpected",
		"layout.limit_reached",
		"legal.acceptance_required",
		"legal.version_outdated",
		"level.code_taken",
		"level.not_empty",
		"level.not_found",
		"level.retired",
		"lot.closure_invalid",
		"lot.closure_not_active",
		"lot.closure_not_found",
		"lot.closure_not_upcoming",
		"lot.closure_overlaps",
		"lot.not_found",
		"lot.space_unknown",
		"overflow_pass.expired",
		"overflow_pass.invalid_state",
		"overflow_pass.not_found",
		"overflow_pass.place_full",
		"overflow_pass.place_unavailable",
		"overflow_place.name_taken",
		"overflow_place.not_found",
		"overflow_place.retired",
		"payment.declined",
		"payment.in_progress",
		"payment.not_found",
		"payment.not_refundable",
		"rate_limit.exceeded",
		"reservation.active_exists",
		"reservation.arrival_in_past",
		"reservation.beyond_horizon",
		"reservation.blocked_no_shows",
		"reservation.capacity_reached",
		"reservation.facility_closed",
		"reservation.invalid_state",
		"reservation.lot_closed",
		"reservation.no_accessible_space",
		"reservation.no_space_now",
		"reservation.not_cancellable",
		"reservation.not_found",
		"reservation.payment_expired",
		"reservation.too_early",
		"reservation.vehicle_change_closed",
		"reservation.window_closed",
		"session.logout_unconfirmed",
		"simulator.already_running",
		"simulator.car_not_found",
		"simulator.not_running",
		"simulator.scenario_unavailable",
		"simulator.unauthorized",
		"space.code_taken",
		"space.last_space",
		"space.not_found",
		"space.occupied",
		"space.retire_over_cap",
		"space.retired",
		"stay.not_closable",
		"stay.not_found",
		"stay.not_ticket",
		"tariff.effective_from_invalid",
		"user.email_taken",
		"user.not_found",
		"user.not_suspendable",
		"validation.failed",
		"vehicle.in_use",
		"vehicle.limit_reached",
		"vehicle.not_found",
		"vehicle.plate_taken",
	}
	all := errcodes.All()
	if len(all) != len(want) {
		t.Fatalf("All() = %v, want %v", all, want)
	}
	for i := range want {
		if all[i] != want[i] {
			t.Errorf("All()[%d] = %q, want %q", i, all[i], want[i])
		}
	}
}

func TestAll_ReturnsCopy(t *testing.T) {
	a := errcodes.All()
	a[0] = "mutated"
	if errcodes.All()[0] == "mutated" {
		t.Fatal("All() exposes internal slice")
	}
}

var m1Codes = []struct {
	c    errcodes.Code
	want string
}{
	{errcodes.AuthUnauthenticated, "auth.unauthenticated"},
	{errcodes.AuthSessionRevoked, "auth.session_revoked"},
	{errcodes.AuthRefreshInvalid, "auth.refresh_invalid"},
	{errcodes.AuthInvalidCredentials, "auth.invalid_credentials"},
	{errcodes.AuthEmailNotVerified, "auth.email_not_verified"},
	{errcodes.AuthAccountSuspended, "auth.account_suspended"},
	{errcodes.AuthForbidden, "auth.forbidden"},
	{errcodes.AuthPasswordIncorrect, "auth.password_incorrect"},
	{errcodes.AuthCodeInvalid, "auth.code_invalid"},
	{errcodes.LegalAcceptanceRequired, "legal.acceptance_required"},
	{errcodes.LegalVersionOutdated, "legal.version_outdated"},
	{errcodes.UserEmailTaken, "user.email_taken"},
	{errcodes.VehicleNotFound, "vehicle.not_found"},
	{errcodes.VehiclePlateTaken, "vehicle.plate_taken"},
	{errcodes.VehicleLimitReached, "vehicle.limit_reached"},
	{errcodes.VehicleInUse, "vehicle.in_use"},
	{errcodes.RateLimitExceeded, "rate_limit.exceeded"},
	{errcodes.HTTPInvalidJSON, "http.invalid_json"},
	{errcodes.HTTPPayloadTooLarge, "http.payload_too_large"},
	{errcodes.HTTPUnsupportedMediaType, "http.unsupported_media_type"},
}

func TestCatalog_M1Codes(t *testing.T) {
	if len(m1Codes) != 20 {
		t.Fatalf("expected 20 M1 codes, table has %d", len(m1Codes))
	}
	all := errcodes.All()
	for _, tc := range m1Codes {
		if string(tc.c) != tc.want {
			t.Errorf("constant = %q, want %q", tc.c, tc.want)
		}
		if !slices.Contains(all, tc.c) {
			t.Errorf("%q missing from All()", tc.c)
		}
	}
}

var m2Codes = []struct {
	c    errcodes.Code
	want string
}{
	{errcodes.DeviceUnauthenticated, "device.unauthenticated"},
	{errcodes.DeviceTimestampOutOfWindow, "device.timestamp_out_of_window"},
	{errcodes.DeviceEventNotAllowed, "device.event_not_allowed"},
	{errcodes.DeviceEventConflict, "device.event_conflict"},
	{errcodes.LotNotFound, "lot.not_found"},
	{errcodes.LotSpaceUnknown, "lot.space_unknown"},
	{errcodes.GateLotFull, "gate.lot_full"},
	{errcodes.GateLotPhysicallyFull, "gate.lot_physically_full"},
	{errcodes.GateLotClosed, "gate.lot_closed"},
	{errcodes.GateCredentialInvalid, "gate.credential_invalid"},
	{errcodes.GateCredentialInUse, "gate.credential_in_use"},
	{errcodes.GatePaymentRequired, "gate.payment_required"},
	{errcodes.GateAmountMismatch, "gate.amount_mismatch"},
	{errcodes.GateNothingDue, "gate.nothing_due"},
	{errcodes.GateStayUnknown, "gate.stay_unknown"},
	{errcodes.GateExitNotAuthorized, "gate.exit_not_authorized"},
	{errcodes.GateDuplicatePass, "gate.duplicate_pass"},
	{errcodes.SimulatorUnauthorized, "simulator.unauthorized"},
	{errcodes.SimulatorAlreadyRunning, "simulator.already_running"},
	{errcodes.SimulatorNotRunning, "simulator.not_running"},
	{errcodes.SimulatorScenarioUnavailable, "simulator.scenario_unavailable"},
	{errcodes.SimulatorCarNotFound, "simulator.car_not_found"},
	{errcodes.SessionLogoutUnconfirmed, "session.logout_unconfirmed"},
}

func TestCatalog_M2Codes(t *testing.T) {
	if len(m2Codes) != 23 {
		t.Fatalf("expected 23 M2 codes, table has %d", len(m2Codes))
	}
	all := errcodes.All()
	for _, tc := range m2Codes {
		if string(tc.c) != tc.want {
			t.Errorf("constant = %q, want %q", tc.c, tc.want)
		}
		if !slices.Contains(all, tc.c) {
			t.Errorf("%q missing from All()", tc.c)
		}
	}
}

var m3Codes = []struct {
	c    errcodes.Code
	want string
}{
	{errcodes.ReservationNotFound, "reservation.not_found"},
	{errcodes.ReservationCapacityReached, "reservation.capacity_reached"},
	{errcodes.ReservationActiveExists, "reservation.active_exists"},
	{errcodes.ReservationBlockedNoShows, "reservation.blocked_no_shows"},
	{errcodes.ReservationLotClosed, "reservation.lot_closed"},
	{errcodes.ReservationNoSpaceNow, "reservation.no_space_now"},
	{errcodes.ReservationArrivalInPast, "reservation.arrival_in_past"},
	{errcodes.ReservationBeyondHorizon, "reservation.beyond_horizon"},
	{errcodes.ReservationInvalidState, "reservation.invalid_state"},
	{errcodes.ReservationPaymentExpired, "reservation.payment_expired"},
	{errcodes.ReservationVehicleChangeClosed, "reservation.vehicle_change_closed"},
	{errcodes.ReservationTooEarly, "reservation.too_early"},
	{errcodes.ReservationWindowClosed, "reservation.window_closed"},
	{errcodes.PaymentDeclined, "payment.declined"},
	{errcodes.PaymentInProgress, "payment.in_progress"},
	{errcodes.PaymentNotFound, "payment.not_found"},
	{errcodes.IdempotencyKeyReused, "idempotency.key_reused"},
}

func TestCatalog_M3Codes(t *testing.T) {
	if len(m3Codes) != 17 {
		t.Fatalf("expected 17 M3 codes, table has %d", len(m3Codes))
	}
	all := errcodes.All()
	for _, tc := range m3Codes {
		if string(tc.c) != tc.want {
			t.Errorf("constant = %q, want %q", tc.c, tc.want)
		}
		if !slices.Contains(all, tc.c) {
			t.Errorf("%q missing from All()", tc.c)
		}
	}
}

func TestCatalog_FormatAndUnique(t *testing.T) {
	format := regexp.MustCompile(`^[a-z][a-z0-9_]*[.][a-z][a-z0-9_]*$`)
	seen := map[errcodes.Code]bool{}
	for _, c := range errcodes.All() {
		if !format.MatchString(string(c)) {
			t.Errorf("%q does not match code format", c)
		}
		if seen[c] {
			t.Errorf("duplicate code %q", c)
		}
		seen[c] = true
	}
}

var m4Codes = []struct {
	c    errcodes.Code
	want string
}{
	{errcodes.AdminReasonRequired, "admin.reason_required"},
	{errcodes.ReservationNotCancellable, "reservation.not_cancellable"},
	{errcodes.ReservationFacilityClosed, "reservation.facility_closed"},
	{errcodes.StayNotFound, "stay.not_found"},
	{errcodes.StayNotClosable, "stay.not_closable"},
	{errcodes.StayNotTicket, "stay.not_ticket"},
	{errcodes.LotClosureOverlaps, "lot.closure_overlaps"},
	{errcodes.LotClosureInvalid, "lot.closure_invalid"},
	{errcodes.LotClosureNotActive, "lot.closure_not_active"},
	{errcodes.LotClosureNotUpcoming, "lot.closure_not_upcoming"},
	{errcodes.LotClosureNotFound, "lot.closure_not_found"},
	{errcodes.SpaceNotFound, "space.not_found"},
}

func TestCatalog_M4Ops(t *testing.T) {
	if len(m4Codes) != 12 {
		t.Fatalf("expected 12 M4 ops codes, table has %d", len(m4Codes))
	}
	format := regexp.MustCompile(`^[a-z][a-z0-9_]*[.][a-z][a-z0-9_]*$`)
	all := errcodes.All()
	seen := map[errcodes.Code]bool{}
	for _, tc := range m4Codes {
		if string(tc.c) != tc.want {
			t.Errorf("constant = %q, want %q", tc.c, tc.want)
		}
		if !format.MatchString(tc.want) {
			t.Errorf("%q does not match <domain>.<reason>", tc.want)
		}
		if !slices.Contains(all, tc.c) {
			t.Errorf("%q missing from All()", tc.c)
		}
		if seen[tc.c] {
			t.Errorf("duplicate %q in table", tc.c)
		}
		seen[tc.c] = true
	}
}

var m4ConfigCodes = []struct {
	c    errcodes.Code
	want string
}{
	{errcodes.TariffEffectiveFromInvalid, "tariff.effective_from_invalid"},
	{errcodes.DeviceNotFound, "device.not_found"},
	{errcodes.DeviceNameTaken, "device.name_taken"},
	{errcodes.DeviceRevoked, "device.revoked"},
	{errcodes.DeviceFleetManaged, "device.fleet_managed"},
	{errcodes.CardNotFound, "card.not_found"},
	{errcodes.CardUIDTaken, "card.uid_taken"},
	{errcodes.UserNotFound, "user.not_found"},
	{errcodes.UserNotSuspendable, "user.not_suspendable"},
	{errcodes.AccountDeletionBlocked, "account.deletion_blocked"},
}

func TestCatalog_M4Config(t *testing.T) {
	all := errcodes.All()
	pattern := regexp.MustCompile(`^[a-z]+(_[a-z]+)*\.[a-z]+(_[a-z]+)*$`)
	seen := map[errcodes.Code]bool{}
	for _, tc := range m4ConfigCodes {
		if string(tc.c) != tc.want {
			t.Errorf("constant = %q, want %q", tc.c, tc.want)
		}
		if !pattern.MatchString(tc.want) {
			t.Errorf("%q is not <domain>.<reason>", tc.want)
		}
		if seen[tc.c] {
			t.Errorf("%q listed twice", tc.c)
		}
		seen[tc.c] = true
		if n := slices.Index(all, tc.c); n < 0 {
			t.Errorf("%q missing from All()", tc.c)
		}
	}
	if len(slices.Compact(slices.Clone(all))) != len(all) {
		t.Error("All() holds a duplicate code")
	}
}

func TestCatalog_M4Analytics(t *testing.T) {
	all := errcodes.All()
	pattern := regexp.MustCompile(`^[a-z]+(_[a-z]+)*.[a-z]+(_[a-z]+)*$`)
	c := errcodes.AnalyticsRangeInvalid
	if string(c) != "analytics.range_invalid" {
		t.Errorf("constant = %q, want %q", c, "analytics.range_invalid")
	}
	if !pattern.MatchString(string(c)) {
		t.Errorf("%q is not <domain>.<reason>", c)
	}
	if slices.Index(all, c) < 0 {
		t.Errorf("%q missing from All()", c)
	}
	if len(slices.Compact(slices.Clone(all))) != len(all) {
		t.Error("All() holds a duplicate code")
	}
}

func TestCatalog_M4Monitoring(t *testing.T) {
	all := errcodes.All()
	pattern := regexp.MustCompile(`^[a-z]+(_[a-z]+)*\.[a-z]+(_[a-z]+)*$`)
	for _, tc := range []struct {
		code errcodes.Code
		want string
	}{
		{errcodes.AlertNotFound, "alert.not_found"},
		{errcodes.AlertAlreadyResolved, "alert.already_resolved"},
		{errcodes.PaymentNotRefundable, "payment.not_refundable"},
	} {
		if string(tc.code) != tc.want {
			t.Errorf("constant = %q, want %q", tc.code, tc.want)
		}
		if !pattern.MatchString(string(tc.code)) {
			t.Errorf("%q is not <domain>.<reason>", tc.code)
		}
		if slices.Index(all, tc.code) < 0 {
			t.Errorf("%q missing from All()", tc.code)
		}
	}
	if len(slices.Compact(slices.Clone(all))) != len(all) {
		t.Error("All() holds a duplicate code")
	}
}

var clientSpacesPlacesCodes = []struct {
	c    errcodes.Code
	want string
}{
	{errcodes.LevelNotFound, "level.not_found"},
	{errcodes.LevelCodeTaken, "level.code_taken"},
	{errcodes.LevelNotEmpty, "level.not_empty"},
	{errcodes.LevelRetired, "level.retired"},
	{errcodes.BlockNotFound, "block.not_found"},
	{errcodes.BlockCodeTaken, "block.code_taken"},
	{errcodes.BlockNotEmpty, "block.not_empty"},
	{errcodes.BlockRetired, "block.retired"},
	{errcodes.SpaceCodeTaken, "space.code_taken"},
	{errcodes.SpaceOccupied, "space.occupied"},
	{errcodes.SpaceRetired, "space.retired"},
	{errcodes.SpaceRetireOverCap, "space.retire_over_cap"},
	{errcodes.SpaceLastSpace, "space.last_space"},
	{errcodes.LayoutLimitReached, "layout.limit_reached"},
	{errcodes.OverflowPlaceNotFound, "overflow_place.not_found"},
	{errcodes.OverflowPlaceNameTaken, "overflow_place.name_taken"},
	{errcodes.OverflowPlaceRetired, "overflow_place.retired"},
}

func TestCatalog_ClientSpacesPlaces(t *testing.T) {
	all := errcodes.All()
	pattern := regexp.MustCompile(`^[a-z]+(_[a-z]+)*.[a-z]+(_[a-z]+)*$`)
	seen := map[errcodes.Code]bool{}
	for _, tc := range clientSpacesPlacesCodes {
		if string(tc.c) != tc.want {
			t.Errorf("constant = %q, want %q", tc.c, tc.want)
		}
		if !pattern.MatchString(tc.want) {
			t.Errorf("%q is not <domain>.<reason>", tc.want)
		}
		if seen[tc.c] {
			t.Errorf("%q listed twice", tc.c)
		}
		seen[tc.c] = true
		if slices.Index(all, tc.c) < 0 {
			t.Errorf("%q missing from All()", tc.c)
		}
	}
	if len(clientSpacesPlacesCodes) != 17 {
		t.Errorf("listed %d codes, want 17", len(clientSpacesPlacesCodes))
	}
}

func TestCatalog_ClientAssignedSpace(t *testing.T) {
	if errcodes.ReservationNoAccessibleSpace != "reservation.no_accessible_space" {
		t.Errorf("constant = %q, want %q", errcodes.ReservationNoAccessibleSpace, "reservation.no_accessible_space")
	}
	if slices.Index(errcodes.All(), errcodes.ReservationNoAccessibleSpace) < 0 {
		t.Errorf("%q missing from All()", errcodes.ReservationNoAccessibleSpace)
	}
}

var clientStaffDeskCodes = []struct {
	c    errcodes.Code
	want string
}{
	{errcodes.ArrivalExceptionNotEligible, "arrival_exception.not_eligible"},
	{errcodes.ArrivalExceptionExists, "arrival_exception.exists"},
	{errcodes.OverflowPassNotFound, "overflow_pass.not_found"},
	{errcodes.OverflowPassPlaceFull, "overflow_pass.place_full"},
	{errcodes.OverflowPassPlaceUnavailable, "overflow_pass.place_unavailable"},
	{errcodes.OverflowPassInvalidState, "overflow_pass.invalid_state"},
	{errcodes.OverflowPassExpired, "overflow_pass.expired"},
	{errcodes.AttendantNotFound, "attendant.not_found"},
	{errcodes.AttendantPlaceUnavailable, "attendant.place_unavailable"},
}

func TestCatalog_ClientStaffDesk(t *testing.T) {
	all := errcodes.All()
	for _, tc := range clientStaffDeskCodes {
		if string(tc.c) != tc.want {
			t.Errorf("constant = %q, want %q", tc.c, tc.want)
		}
		if slices.Index(all, tc.c) < 0 {
			t.Errorf("%q missing from All()", tc.c)
		}
	}
	if len(clientStaffDeskCodes) != 9 {
		t.Errorf("listed %d codes, want 9", len(clientStaffDeskCodes))
	}
}
