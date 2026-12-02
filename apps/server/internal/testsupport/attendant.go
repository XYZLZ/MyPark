package testsupport

import (
	"fmt"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"
)

// SeededUser is a user inserted straight into the database with a live web
// session and its signed access token.
type SeededUser struct {
	ID        int64
	PublicID  uuid.UUID
	SessionID uuid.UUID
	Email     string
	Token     string
}

var attendantSeq atomic.Int64

// SeedAttendant inserts an overflow place of lotID, then an active attendant
// bound to it (the users_attendant_place_check needs a place) with a live web
// session. sign mints the access token for the new subject and session, so
// the caller's signer decides the audience. passwordHash may be empty.
func SeedAttendant(t testing.TB, db *TestDB, lotID int64, passwordHash string, now time.Time,
	sign func(subject, session uuid.UUID) (string, error),
) (placeID int64, u SeededUser) {
	t.Helper()
	n := attendantSeq.Add(1)
	err := db.Super.QueryRow(t.Context(),
		`insert into overflow_places (lot_id, name, address, capacity)
		 values ($1, $2, 'Calle Seed 1', 10) returning id`,
		lotID, fmt.Sprintf("Seed place %d-%s", n, uuid.NewString()[:8])).Scan(&placeID)
	if err != nil {
		t.Fatalf("seed attendant place: %v", err)
	}
	return placeID, SeedAttendantAt(t, db, placeID, passwordHash, now, sign)
}

// SeedAttendantAt inserts an active attendant bound to an existing overflow
// place, with a live web session (see SeedAttendant).
func SeedAttendantAt(t testing.TB, db *TestDB, placeID int64, passwordHash string, now time.Time,
	sign func(subject, session uuid.UUID) (string, error),
) (u SeededUser) {
	t.Helper()
	n := attendantSeq.Add(1)
	ctx := t.Context()
	u.Email = fmt.Sprintf("attendant%d-%s@example.test", n, uuid.NewString()[:8])
	var hash any
	if passwordHash != "" {
		hash = passwordHash
	}
	err := db.Super.QueryRow(ctx, `
		insert into users (email, password_hash, first_name, last_name, role, status, locale, email_verified_at, attendant_place_id)
		values ($1, $2, 'Seed', 'Attendant', 'attendant', 'active', 'en', $3, $4)
		returning id, public_id`, u.Email, hash, now, placeID).Scan(&u.ID, &u.PublicID)
	if err != nil {
		t.Fatalf("seed attendant: %v", err)
	}
	err = db.Super.QueryRow(ctx, `
		insert into auth_sessions (user_id, client_kind, absolute_expires_at)
		values ($1, 'web', $2) returning public_id`, u.ID, now.Add(24*time.Hour)).Scan(&u.SessionID)
	if err != nil {
		t.Fatalf("seed attendant session: %v", err)
	}
	if sign != nil {
		if u.Token, err = sign(u.PublicID, u.SessionID); err != nil {
			t.Fatalf("sign attendant token: %v", err)
		}
	}
	return u
}
