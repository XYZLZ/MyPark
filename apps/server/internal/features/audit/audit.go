// Package audit defines the append-only audit trail. Entries hold ids, action
// names and changed field names only: never emails, names, phones, plates,
// codes, tokens, hashes or any other value (OC-26).
package audit

import "context"

// ActorKind is who performed an audited action.
type ActorKind string

// Actor kinds stored in audit_log.actor_kind.
const (
	ActorUser      ActorKind = "user"
	ActorAdmin     ActorKind = "admin"
	ActorSystem    ActorKind = "system"
	ActorAnonymous ActorKind = "anonymous"
)

// Audited actions (spec section 12 and OC-39).
const (
	AuthRegistered             = "auth.registered"
	AuthRegistrationReplaced   = "auth.registration_replaced"
	AuthEmailVerified          = "auth.email_verified"
	AuthLoginSucceeded         = "auth.login_succeeded"
	AuthLoginFailed            = "auth.login_failed"
	AuthRefreshReuseDetected   = "auth.refresh_reuse_detected"
	AuthLogout                 = "auth.logout"
	AuthLogoutAll              = "auth.logout_all"
	AuthPasswordResetRequested = "auth.password_reset_requested"
	AuthPasswordReset          = "auth.password_reset"
	UserProfileUpdated         = "user.profile_updated"
	UserLegalAccepted          = "user.legal_accepted"
	UserDeleted                = "user.deleted"
	AdminCreated               = "admin.created"
	AdminInvitationAccepted    = "admin.invitation_accepted"
	AdminInvitationReissued    = "admin.invitation_reissued"
	AdminSeeded                = "admin.seeded"
	GateEmployeeEntry          = "gate.employee_entry"
	GateLateEntryPass          = "gate.late_entry_pass"
	GateRevokedCardExit        = "gate.revoked_card_exit"

	// M4 admin actions (design 13). Every mutation carries a reason.
	ReservationViewed           = "reservation.viewed"
	ReservationCancelledByAdmin = "reservation.cancelled_by_admin"
	ReservationArrivalException = "reservation.arrival_exception"
	StayViewed                  = "stay.viewed"
	StayForceClosed             = "stay.force_closed"
	StayLostTicketMarked        = "stay.lost_ticket_marked"
	StayDeskAdmitted            = "stay.desk_admitted"
	LotUpdated                  = "lot.updated"
	LotClosureScheduled         = "lot.closure_scheduled"
	LotClosureEnded             = "lot.closure_ended"
	LotClosureCancelled         = "lot.closure_cancelled"
	SpaceOutOfService           = "space.out_of_service"
	SpaceInService              = "space.in_service"
	AdminSearched               = "admin.searched"

	// M4 slice 2 admin actions (plan C22). before/after hold ids, statuses,
	// changed field names and amounts only: never a secret, UID, UID hash,
	// holder name, email or plate.
	TariffVersionCreated = "tariff.version_created"
	PolicyVersionCreated = "policy.version_created"
	DeviceCreated        = "device.created"
	DeviceKeyRotated     = "device.key_rotated"
	DeviceDisabled       = "device.disabled"
	CardRegistered       = "card.registered"
	CardRevoked          = "card.revoked"
	UserSuspended        = "user.suspended"
	UserReactivated      = "user.reactivated"
	UserViewed           = "user.viewed"

	// M4 slice 3: every CSV download writes one row. entity_id names the table
	// ("history", "heatmap", ...); metadata holds the range and row count only.
	AnalyticsExported = "analytics.exported"

	// M4 slice 4: an admin resolves an alert, or refunds a payment by hand.
	AlertResolved          = "alert.resolved"
	PaymentRefundedByAdmin = "payment.refunded_by_admin"

	// Client changes slice 1: the layout. Entity type "level" has EntityID the
	// level code; "block" has "<level code>:<block code>" (the colon passes the
	// audit filter's entity_id pattern and cannot appear in a code).
	LevelCreated = "level.created"
	LevelUpdated = "level.updated"
	LevelRetired = "level.retired"
	BlockCreated = "block.created"
	BlockUpdated = "block.updated"
	BlockRetired = "block.retired"
	// Entity type "space" has EntityID the space code.
	SpaceCreated = "space.created"
	SpaceUpdated = "space.updated"
	SpaceRetired = "space.retired"

	// Entity type "overflow_place" has EntityID the place public id.
	OverflowPlaceCreated = "overflow_place.created"
	OverflowPlaceUpdated = "overflow_place.updated"
	OverflowPlaceRetired = "overflow_place.retired"

	// Client changes slice 3: overflow place attendants (entity type "user", the
	// public id). The invite and revoke rows carry the admin's reason; the
	// invite also has after {place_id}.
	AttendantInvited            = "attendant.invited"
	AttendantInvitationReissued = "attendant.invitation_reissued"
	AttendantInvitationAccepted = "attendant.invitation_accepted"
	AttendantRevoked            = "attendant.revoked"

	// Client changes slice 3: overflow passes (entity type "overflow_pass", the
	// public id). Issue and void carry the admin's reason; the attendant actions
	// have none. The rows hold ids, statuses and channels only, never a plate,
	// an email or the code.
	OverflowPassIssued     = "overflow_pass.issued"
	OverflowPassVoided     = "overflow_pass.voided"
	OverflowPassCheckedIn  = "overflow_pass.checked_in"
	OverflowPassCheckedOut = "overflow_pass.checked_out"
	OverflowPassScanned    = "overflow_pass.scanned"

	// Client changes slice 2: the system moves a confirmed reservation to another
	// space (entity type "reservation", the public id). before {space}, after
	// {space, reason}; a space is a code, or null for none.
	ReservationSpaceReassigned = "reservation.space_reassigned"
)

// MetaReplacedPendingDriver is the metadata key set to true on admin.created
// when an invite took over a never-verified driver row (OC-39).
const MetaReplacedPendingDriver = "replaced_pending_driver"

// Entry is one audit record. EntityID is a public id, never an internal one
// or a personal value. Before and After hold non-PII metadata only; for
// profile changes that means field names, never values.
type Entry struct {
	Action      string
	Actor       ActorKind
	ActorUserID *int64
	EntityType  string
	EntityID    string
	Before      map[string]any
	After       map[string]any
	// Reason is the admin-supplied justification (3..500 runes); empty stores NULL.
	Reason string
}

// Recorder appends entries to the audit log.
type Recorder interface {
	// Record writes e in the transaction carried by ctx, filling the client
	// IP and request id from ctx. It fails with database.ErrNoTx when ctx has
	// no transaction, so an audit row always commits or rolls back with the
	// action it describes.
	Record(ctx context.Context, e Entry) error
}
