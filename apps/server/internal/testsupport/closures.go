package testsupport

import (
	"context"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
)

// Querier is a pool or a transaction: InsertClosure runs on either, so a test
// can insert a closure inside the transaction that cancels its reservations.
type Querier interface {
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}

// InsertClosure inserts a live closure of the lot for [start, end), open-ended
// when end is nil, created by adminID, and returns its id. It writes the row
// only: the lot status, the reservations and the audit row are the caller's.
func InsertClosure(t testing.TB, db Querier, lotID int64, start time.Time, end *time.Time, adminID int64) int64 {
	t.Helper()
	var id int64
	if err := db.QueryRow(t.Context(),
		`insert into lot_closures (lot_id, period, reason, created_by)
		 values ($1, tstzrange($2::timestamptz, $3::timestamptz, '[)'), 'Mantenimiento programado', $4)
		 returning id`, lotID, start, end, adminID).Scan(&id); err != nil {
		t.Fatalf("testsupport: insert closure of lot %d: %v", lotID, err)
	}
	return id
}
