package reservations

import "context"

// AdminListForUser returns at most limit of the user's reservations in the
// lot, newest first, for the admin user detail. It is not audited: the user
// detail read is (user.viewed). The caller has already checked the actor.
func (s *Service) AdminListForUser(ctx context.Context, lotID, userID int64, limit int) ([]AdminReservation, error) {
	return s.repo.AdminListForUser(ctx, lotID, userID, limit)
}
