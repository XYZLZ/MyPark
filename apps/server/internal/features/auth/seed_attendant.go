package auth

import (
	"context"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/secret"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database/dbgen"
)

// SeedAttendantInput is a demo attendant to seed. The caller supplies the
// password and the id of the overflow place the attendant works at.
type SeedAttendantInput struct {
	Email, FirstName, LastName string
	Password                   secret.String
	PlaceID                    int64
}

// SeedAttendant creates an attendant that has already accepted an invitation:
// active, email verified, role attendant, bound to PlaceID. It exists only for
// the demo seed, which cannot run the invitation email flow. It must run
// inside a transaction and is idempotent on the email: an existing account is
// never rehashed or rebound. Only the argon2id hash is stored; the password is
// never logged or audited.
func SeedAttendant(ctx context.Context, d SeedDeps, in SeedAttendantInput) (created bool, err error) {
	tx, err := database.MustTx(ctx)
	if err != nil {
		return false, err
	}
	q := dbgen.New(tx)
	email := NormalizeEmail(in.Email)
	// Look first: hashing is the expensive part and a rerun must not pay it.
	if _, err := q.GetLiveUserIDByEmail(ctx, email); err == nil {
		return false, nil
	} else if !errors.Is(err, pgx.ErrNoRows) {
		return false, fmt.Errorf("auth: look up seed attendant: %w", safeSeedError(err))
	}
	hash, err := hashPassword(ctx, d.Hasher, in.Password)
	if err != nil {
		return false, err
	}
	rows, err := q.InsertSeedAttendant(ctx, dbgen.InsertSeedAttendantParams{
		Email: email, PasswordHash: pgtype.Text{String: hash, Valid: true},
		FirstName: in.FirstName, LastName: in.LastName, PlaceID: pgtype.Int8{Int64: in.PlaceID, Valid: true},
		Now: pgtype.Timestamptz{Time: d.Clock.Now(), Valid: true},
	})
	if err != nil {
		return false, fmt.Errorf("auth: insert seed attendant: %w", safeSeedError(err))
	}
	return rows == 1, nil
}
