package database_test

import (
	"strings"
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

// TestGrants_SessionsSuspendedReason pins the auth_sessions revoked_reason
// check (migration 00013): suspension revokes sessions with its own reason,
// and an unknown reason is still refused.
func TestGrants_SessionsSuspendedReason(t *testing.T) {
	db := testsupport.NewTestDB(t)

	var def string
	if err := db.Super.QueryRow(t.Context(),
		`select pg_get_constraintdef(oid) from pg_constraint
		  where conrelid = 'auth_sessions'::regclass and conname = 'auth_sessions_revoked_reason_check'`).Scan(&def); err != nil {
		t.Fatalf("constraint auth_sessions_revoked_reason_check: %v", err)
	}
	if !strings.Contains(def, "account_suspended") {
		t.Errorf("constraint = %s, want account_suspended", def)
	}

	uid := newUserID(t, db.App, "suspended@x.do")
	const ins = `insert into auth_sessions (user_id, client_kind, absolute_expires_at) values ($1, 'web', now() + interval '1 day')`
	if _, err := db.App.Exec(t.Context(), ins, uid); err != nil {
		t.Fatal(err)
	}
	if got := execCode(t, db.App, `update auth_sessions set revoked_at = now(), revoked_reason = 'bogus' where user_id = $1`, uid); got != sqlStateCheckViolation {
		t.Errorf("bogus reason: SQLSTATE %q, want %s", got, sqlStateCheckViolation)
	}
	if got := execCode(t, db.App, `update auth_sessions set revoked_at = now(), revoked_reason = 'account_suspended' where user_id = $1`, uid); got != "" {
		t.Errorf("account_suspended: SQLSTATE %q, want success", got)
	}
}
