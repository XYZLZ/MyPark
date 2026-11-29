package testsupport

import (
	"testing"
	"time"
)

// SetSpaceKind sets the kind ('standard' or 'accessible') of one space of the
// lot, straight in the database.
func SetSpaceKind(t testing.TB, db *TestDB, lotID int64, code, kind string) {
	t.Helper()
	tag, err := db.Super.Exec(t.Context(), `update spaces set kind = $3 where lot_id = $1 and code = $2`, lotID, code, kind)
	if err != nil {
		t.Fatalf("testsupport: set kind of space %s: %v", code, err)
	}
	if tag.RowsAffected() != 1 {
		t.Fatalf("testsupport: set kind of space %s: %d rows, want 1", code, tag.RowsAffected())
	}
}

// SetSpaceStatus sets the status ('free', 'occupied' or 'out_of_service') and
// the sensor timestamp of one space of the lot, straight in the database.
func SetSpaceStatus(t testing.TB, db *TestDB, lotID int64, code, status string, sensorAt time.Time) {
	t.Helper()
	tag, err := db.Super.Exec(t.Context(),
		`update spaces set status = $3, sensor_updated_at = $4 where lot_id = $1 and code = $2`,
		lotID, code, status, sensorAt)
	if err != nil {
		t.Fatalf("testsupport: set status of space %s: %v", code, err)
	}
	if tag.RowsAffected() != 1 {
		t.Fatalf("testsupport: set status of space %s: %d rows, want 1", code, tag.RowsAffected())
	}
}
