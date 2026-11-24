package database_test

import (
	"testing"

	"github.com/XYZLZ/MyPark/apps/server/internal/testsupport"
)

// TestGrants_M4Tables checks the privileges of mypark_app on the M4 ops
// tables: snapshots are append-only, nothing else here can be deleted, and the
// audit log stays append-only.
func TestGrants_M4Tables(t *testing.T) {
	db := testsupport.NewTestDB(t)

	// Each privilege is checked on its own: has_table_privilege with a list
	// is true when ANY privilege is held.
	privs := func(table string, want map[string]bool) {
		t.Helper()
		for priv, allowed := range want {
			var ok bool
			if err := db.Super.QueryRow(t.Context(),
				"select has_table_privilege('mypark_app', $1, $2)", table, priv).Scan(&ok); err != nil {
				t.Fatalf("has_table_privilege(%s, %s): %v", table, priv, err)
			}
			if ok != allowed {
				t.Errorf("mypark_app %s on %s = %v, want %v", priv, table, ok, allowed)
			}
		}
	}
	privs("occupancy_snapshots", map[string]bool{"SELECT": true, "INSERT": true, "UPDATE": false, "DELETE": false, "TRUNCATE": false})
	privs("service_heartbeats", map[string]bool{"SELECT": true, "INSERT": true, "UPDATE": true, "DELETE": false, "TRUNCATE": false})
	privs("lot_closures", map[string]bool{"SELECT": true, "INSERT": true, "UPDATE": true, "DELETE": false, "TRUNCATE": false})
	privs("reconciliation_state", map[string]bool{"SELECT": true, "INSERT": true, "UPDATE": true, "DELETE": false, "TRUNCATE": false})
	privs("audit_log", map[string]bool{"SELECT": true, "INSERT": true, "UPDATE": false, "DELETE": false, "TRUNCATE": false})

	for _, table := range []string{"occupancy_snapshots", "service_heartbeats", "lot_closures", "reconciliation_state"} {
		for _, stmt := range []string{"delete from " + table, "truncate " + table} {
			if got := execCode(t, db.App, stmt); got != sqlStateInsufficientPrivilege {
				t.Errorf("%q as mypark_app: SQLSTATE %q, want %s", stmt, got, sqlStateInsufficientPrivilege)
			}
		}
	}
	if got := execCode(t, db.App, "update occupancy_snapshots set occupied = 0"); got != sqlStateInsufficientPrivilege {
		t.Errorf("update occupancy_snapshots: SQLSTATE %q, want %s", got, sqlStateInsufficientPrivilege)
	}
	if got := execCode(t, db.App, "update audit_log set action = 'x'"); got != sqlStateInsufficientPrivilege {
		t.Errorf("update audit_log: SQLSTATE %q, want %s", got, sqlStateInsufficientPrivilege)
	}
}
