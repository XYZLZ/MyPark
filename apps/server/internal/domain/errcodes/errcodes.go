// Package errcodes is the catalog of stable API error codes. Codes follow
// the "<domain>.<reason>" snake_case format and are the client contract:
// clients translate the code and never show the error message to end users.
package errcodes

//go:generate go run ./gen -out ../../../../../packages/contracts/src/error-codes.ts

import "slices"

// Code is a stable, machine-readable API error code.
type Code string

// Error codes. Add new codes here and to the catalog below.
const (
	InternalUnexpected   Code = "internal.unexpected"
	HTTPNotFound         Code = "http.not_found"
	HTTPMethodNotAllowed Code = "http.method_not_allowed"
	HealthNotReady       Code = "health.not_ready"
	ValidationFailed     Code = "validation.failed"

	AuthUnauthenticated      Code = "auth.unauthenticated"
	AuthSessionRevoked       Code = "auth.session_revoked"
	AuthRefreshInvalid       Code = "auth.refresh_invalid"
	AuthInvalidCredentials   Code = "auth.invalid_credentials"
	AuthEmailNotVerified     Code = "auth.email_not_verified"
	AuthAccountSuspended     Code = "auth.account_suspended"
	AuthForbidden            Code = "auth.forbidden"
	AuthPasswordIncorrect    Code = "auth.password_incorrect"
	AuthCodeInvalid          Code = "auth.code_invalid"
	LegalAcceptanceRequired  Code = "legal.acceptance_required"
	LegalVersionOutdated     Code = "legal.version_outdated"
	UserEmailTaken           Code = "user.email_taken"
	VehicleNotFound          Code = "vehicle.not_found"
	VehiclePlateTaken        Code = "vehicle.plate_taken"
	VehicleLimitReached      Code = "vehicle.limit_reached"
	VehicleInUse             Code = "vehicle.in_use"
	RateLimitExceeded        Code = "rate_limit.exceeded"
	HTTPInvalidJSON          Code = "http.invalid_json"
	HTTPPayloadTooLarge      Code = "http.payload_too_large"
	HTTPUnsupportedMediaType Code = "http.unsupported_media_type"

	DeviceUnauthenticated      Code = "device.unauthenticated"
	DeviceTimestampOutOfWindow Code = "device.timestamp_out_of_window"
	DeviceEventNotAllowed      Code = "device.event_not_allowed"
	DeviceEventConflict        Code = "device.event_conflict"

	LotNotFound     Code = "lot.not_found"
	LotSpaceUnknown Code = "lot.space_unknown"

	GateLotFull           Code = "gate.lot_full"
	GateLotPhysicallyFull Code = "gate.lot_physically_full"
	GateLotClosed         Code = "gate.lot_closed"
	GateCredentialInvalid Code = "gate.credential_invalid"
	GateCredentialInUse   Code = "gate.credential_in_use"
	GatePaymentRequired   Code = "gate.payment_required"
	GateAmountMismatch    Code = "gate.amount_mismatch"
	GateNothingDue        Code = "gate.nothing_due"
	GateStayUnknown       Code = "gate.stay_unknown"
	GateExitNotAuthorized Code = "gate.exit_not_authorized"
	GateDuplicatePass     Code = "gate.duplicate_pass"

	SimulatorUnauthorized        Code = "simulator.unauthorized"
	SimulatorAlreadyRunning      Code = "simulator.already_running"
	SimulatorNotRunning          Code = "simulator.not_running"
	SimulatorScenarioUnavailable Code = "simulator.scenario_unavailable"
	SimulatorCarNotFound         Code = "simulator.car_not_found"

	// M3: reservations and payments. ReservationTooEarly and
	// ReservationWindowClosed are only ever a device `reason`, never an HTTP error.
	ReservationNotFound            Code = "reservation.not_found"
	ReservationCapacityReached     Code = "reservation.capacity_reached"
	ReservationActiveExists        Code = "reservation.active_exists"
	ReservationBlockedNoShows      Code = "reservation.blocked_no_shows"
	ReservationLotClosed           Code = "reservation.lot_closed"
	ReservationNoSpaceNow          Code = "reservation.no_space_now"
	ReservationNoAccessibleSpace   Code = "reservation.no_accessible_space"
	ReservationArrivalInPast       Code = "reservation.arrival_in_past"
	ReservationBeyondHorizon       Code = "reservation.beyond_horizon"
	ReservationInvalidState        Code = "reservation.invalid_state"
	ReservationPaymentExpired      Code = "reservation.payment_expired"
	ReservationVehicleChangeClosed Code = "reservation.vehicle_change_closed"
	ReservationTooEarly            Code = "reservation.too_early"
	ReservationWindowClosed        Code = "reservation.window_closed"
	PaymentDeclined                Code = "payment.declined"
	PaymentInProgress              Code = "payment.in_progress"
	PaymentNotFound                Code = "payment.not_found"
	IdempotencyKeyReused           Code = "idempotency.key_reused"

	// M4 ops: admin actions on reservations, stays, closures and spaces.
	AdminReasonRequired       Code = "admin.reason_required"
	ReservationNotCancellable Code = "reservation.not_cancellable"
	ReservationFacilityClosed Code = "reservation.facility_closed"
	StayNotFound              Code = "stay.not_found"
	StayNotClosable           Code = "stay.not_closable"
	StayNotTicket             Code = "stay.not_ticket"
	LotClosureOverlaps        Code = "lot.closure_overlaps"
	LotClosureInvalid         Code = "lot.closure_invalid"
	LotClosureNotActive       Code = "lot.closure_not_active"
	LotClosureNotUpcoming     Code = "lot.closure_not_upcoming"
	LotClosureNotFound        Code = "lot.closure_not_found"
	SpaceNotFound             Code = "space.not_found"

	// M4 config: tariffs, devices, employee cards, users and account deletion.
	TariffEffectiveFromInvalid Code = "tariff.effective_from_invalid"
	DeviceNotFound             Code = "device.not_found"
	DeviceNameTaken            Code = "device.name_taken"
	DeviceRevoked              Code = "device.revoked"
	DeviceFleetManaged         Code = "device.fleet_managed"
	CardNotFound               Code = "card.not_found"
	CardUIDTaken               Code = "card.uid_taken"
	UserNotFound               Code = "user.not_found"
	UserNotSuspendable         Code = "user.not_suspendable"
	AccountDeletionBlocked     Code = "account.deletion_blocked"

	// M4 analytics: the reports date range.
	AnalyticsRangeInvalid Code = "analytics.range_invalid"

	// M4 monitoring: alerts and the admin refund.
	AlertNotFound        Code = "alert.not_found"
	AlertAlreadyResolved Code = "alert.already_resolved"
	// Client changes slice 1: levels, blocks, spaces and overflow places.
	LevelNotFound          Code = "level.not_found"
	LevelCodeTaken         Code = "level.code_taken"
	LevelNotEmpty          Code = "level.not_empty"
	LevelRetired           Code = "level.retired"
	BlockNotFound          Code = "block.not_found"
	BlockCodeTaken         Code = "block.code_taken"
	BlockNotEmpty          Code = "block.not_empty"
	BlockRetired           Code = "block.retired"
	SpaceCodeTaken         Code = "space.code_taken"
	SpaceOccupied          Code = "space.occupied"
	SpaceRetired           Code = "space.retired"
	SpaceRetireOverCap     Code = "space.retire_over_cap"
	SpaceLastSpace         Code = "space.last_space"
	LayoutLimitReached     Code = "layout.limit_reached"
	OverflowPlaceNotFound  Code = "overflow_place.not_found"
	OverflowPlaceNameTaken Code = "overflow_place.name_taken"
	OverflowPlaceRetired   Code = "overflow_place.retired"

	ArrivalExceptionNotEligible  Code = "arrival_exception.not_eligible"
	ArrivalExceptionExists       Code = "arrival_exception.exists"
	OverflowPassNotFound         Code = "overflow_pass.not_found"
	OverflowPassPlaceFull        Code = "overflow_pass.place_full"
	OverflowPassPlaceUnavailable Code = "overflow_pass.place_unavailable"
	OverflowPassInvalidState     Code = "overflow_pass.invalid_state"
	OverflowPassExpired          Code = "overflow_pass.expired"
	AttendantNotFound            Code = "attendant.not_found"
	AttendantPlaceUnavailable    Code = "attendant.place_unavailable"

	PaymentNotRefundable Code = "payment.not_refundable"

	// Returned by the web BFF only.
	SessionLogoutUnconfirmed Code = "session.logout_unconfirmed"
)

var catalog = []Code{
	InternalUnexpected,
	HTTPNotFound,
	HTTPMethodNotAllowed,
	HealthNotReady,
	ValidationFailed,
	AuthUnauthenticated,
	AuthSessionRevoked,
	AuthRefreshInvalid,
	AuthInvalidCredentials,
	AuthEmailNotVerified,
	AuthAccountSuspended,
	AuthForbidden,
	AuthPasswordIncorrect,
	AuthCodeInvalid,
	LegalAcceptanceRequired,
	LegalVersionOutdated,
	UserEmailTaken,
	VehicleNotFound,
	VehiclePlateTaken,
	VehicleLimitReached,
	VehicleInUse,
	RateLimitExceeded,
	HTTPInvalidJSON,
	HTTPPayloadTooLarge,
	HTTPUnsupportedMediaType,
	DeviceUnauthenticated,
	DeviceTimestampOutOfWindow,
	DeviceEventNotAllowed,
	DeviceEventConflict,
	LotNotFound,
	LotSpaceUnknown,
	GateLotFull,
	GateLotPhysicallyFull,
	GateLotClosed,
	GateCredentialInvalid,
	GateCredentialInUse,
	GatePaymentRequired,
	GateAmountMismatch,
	GateNothingDue,
	GateStayUnknown,
	GateExitNotAuthorized,
	GateDuplicatePass,
	SimulatorUnauthorized,
	SimulatorAlreadyRunning,
	SimulatorNotRunning,
	SimulatorScenarioUnavailable,
	SimulatorCarNotFound,
	SessionLogoutUnconfirmed,
	ReservationNotFound,
	ReservationCapacityReached,
	ReservationActiveExists,
	ReservationBlockedNoShows,
	ReservationLotClosed,
	ReservationNoSpaceNow,
	ReservationNoAccessibleSpace,
	ReservationArrivalInPast,
	ReservationBeyondHorizon,
	ReservationInvalidState,
	ReservationPaymentExpired,
	ReservationVehicleChangeClosed,
	ReservationTooEarly,
	ReservationWindowClosed,
	PaymentDeclined,
	PaymentInProgress,
	PaymentNotFound,
	IdempotencyKeyReused,
	AdminReasonRequired,
	ReservationNotCancellable,
	ReservationFacilityClosed,
	StayNotFound,
	StayNotClosable,
	StayNotTicket,
	LotClosureOverlaps,
	LotClosureInvalid,
	LotClosureNotActive,
	LotClosureNotUpcoming,
	LotClosureNotFound,
	SpaceNotFound,
	TariffEffectiveFromInvalid,
	DeviceNotFound,
	DeviceNameTaken,
	DeviceRevoked,
	DeviceFleetManaged,
	CardNotFound,
	CardUIDTaken,
	UserNotFound,
	UserNotSuspendable,
	AccountDeletionBlocked,
	AnalyticsRangeInvalid,
	AlertNotFound,
	AlertAlreadyResolved,
	PaymentNotRefundable,
	LevelNotFound,
	LevelCodeTaken,
	LevelNotEmpty,
	LevelRetired,
	BlockNotFound,
	BlockCodeTaken,
	BlockNotEmpty,
	BlockRetired,
	SpaceCodeTaken,
	SpaceOccupied,
	SpaceRetired,
	SpaceRetireOverCap,
	SpaceLastSpace,
	LayoutLimitReached,
	OverflowPlaceNotFound,
	OverflowPlaceNameTaken,
	OverflowPlaceRetired,
	ArrivalExceptionNotEligible,
	ArrivalExceptionExists,
	OverflowPassNotFound,
	OverflowPassPlaceFull,
	OverflowPassPlaceUnavailable,
	OverflowPassInvalidState,
	OverflowPassExpired,
	AttendantNotFound,
	AttendantPlaceUnavailable,
}

// All returns every known code, sorted ascending. The returned slice is a
// fresh copy and may be modified by the caller.
func All() []Code {
	out := slices.Clone(catalog)
	slices.Sort(out)
	return out
}
