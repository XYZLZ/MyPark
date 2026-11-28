package database_test

import (
	"testing"

	"github.com/XYZLZ/MyPark/apps/server/internal/testsupport"
)

// TestGrants_LayoutNoDelete checks that levels, blocks, spaces and overflow
// places are retired, never deleted: mypark_app cannot delete or truncate
// them, but it can still read and write them.
func TestGrants_LayoutNoDelete(t *testing.T) {
	db := testsupport.NewTestDB(t)

	for _, table := range []string{"lot_levels", "lot_blocks", "overflow_places", "spaces"} {
		for _, stmt := range []string{"delete from " + table, "truncate " + table} {
			if got := execCode(t, db.App, stmt); got != sqlStateInsufficientPrivilege {
				t.Errorf("%q as mypark_app: SQLSTATE %q, want %s", stmt, got, sqlStateInsufficientPrivilege)
			}
		}
		for _, priv := range []string{"SELECT", "INSERT", "UPDATE"} {
			var ok bool
			if err := db.Super.QueryRow(t.Context(),
				"select has_table_privilege('mypark_app', $1, $2)", table, priv).Scan(&ok); err != nil {
				t.Fatalf("has_table_privilege(%s, %s): %v", table, priv, err)
			}
			if !ok {
				t.Errorf("mypark_app lacks %s on %s", priv, table)
			}
		}
	}
}
