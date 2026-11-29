package reservations

import (
	"context"
)

// spaceAssignPrefix is "MPSA" in ASCII. The advisory key of a lot is this
// prefix in the high 32 bits and the lot id in the low 32. It cannot collide
// with the seed lock, 0x4D595041524B4144 ("MYPARKAD", features/auth/seed_admin.go:23).
const spaceAssignPrefix = 0x4D505341

// SpaceAssignKey is the advisory lock key that serializes the choice of a
// space in one lot (design D3): 0x4D505341<<32 | lotID. It is exported for
// A lot id above 2^32 folds into the prefix bits (a negligible collision).
// the Postgres repository, which takes the lock, and for tests that hold it.
func SpaceAssignKey(lotID int64) int64 {
	return spaceAssignPrefix<<32 | lotID
}

// PickInput is what the chooser needs to find a space for one reservation.
type PickInput struct {
	LotID, ReservationID int64
	// Accessible picks a space of kind 'accessible'; otherwise 'standard'. A
	// standard booking never gets an accessible space and the reverse
	// (developer call 9).
	Accessible bool
	Window     Window
	// FreeNow is true when the window contains now: only a space whose sensor
	// status is 'free' qualifies.
	FreeNow bool
	// ExcludeSpaceID is a space to skip, or 0 for none.
	ExcludeSpaceID int64
}

// Assignment is the space the chooser found, with the names the emails show.
type Assignment struct {
	SpaceID                                          int64
	Code, LevelCode, LevelName, BlockCode, BlockName string
}

// pick takes the lot's assignment lock and then chooses a space (design D2,
// D3). ok is false when no space qualifies.
//
// Lock order of an assignment, a refinement of design 8.1 and slice 1 D5:
//
//	lot_occupancy (only when the window is open now, the caller's LockLot)
//	-> reservations (the caller's row lock)
//	-> advisory lock of the lot (here)
//	-> spaces and reservations (the reads of PickSpace, unlocked)
//	-> payments -> reconciliation_alerts -> audit_log -> outbox_messages
//
// The advisory lock is taken after the reservation lock and nothing waits on
// another reservation's row while holding it, so two assignments can only
// queue behind each other, never form a cycle. The caller must hold the
// reservation row lock and run inside a transaction: the lock is released at
// commit or rollback, and a statement that starts after it sees the commit of
// the assignment it waited for (READ COMMITTED).
//
// Confirm then takes a key-share lock on the chosen space row (the foreign key
// of reservations.space_id). Rule: no code path may lock a space row FOR UPDATE
// and then take the space-assignment advisory lock, or it can deadlock with a
// confirm that holds the advisory lock and waits for that row.
func (s *Service) pick(ctx context.Context, in PickInput) (Assignment, bool, error) {
	if err := s.repo.LockSpaceAssignment(ctx, in.LotID); err != nil {
		return Assignment{}, false, err
	}
	return s.repo.PickSpace(ctx, in)
}

// noSpaceReason is the details.reason of the space_unassigned alert.
func noSpaceReason(accessible bool) string {
	if accessible {
		return "no_accessible_space"
	}
	return "no_space"
}
