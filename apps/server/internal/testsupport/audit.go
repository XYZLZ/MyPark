package testsupport

import (
	"encoding/json"
	"github.com/jackc/pgx/v5/pgxpool"
	"testing"
)

// AuditRow is the audit_log row AssertAudited found.
type AuditRow struct {
	ActorKind   string
	ActorUserID *int64
	Reason      string
	Before      map[string]any
	After       map[string]any
}

// AssertAudited fails unless audit_log holds exactly one row with action and
// An empty entityID matches a NULL entity_id (admin.searched has none).
// entityID, and returns it. Reason is empty when the column is NULL; Before
// and After are nil when NULL. It reads through db, which must see audit_log (the Super pool).
func AssertAudited(t testing.TB, db *pgxpool.Pool, action, entityID string) AuditRow {
	t.Helper()
	rows, err := db.Query(t.Context(),
		`select actor_kind, actor_user_id, reason, before, after
		 from audit_log where action = $1 and entity_id is not distinct from nullif($2, '')`, action, entityID)
	if err != nil {
		t.Fatalf("AssertAudited: query: %v", err)
	}
	defer rows.Close()
	var out []AuditRow
	for rows.Next() {
		var (
			r             AuditRow
			reason        *string
			before, after []byte
		)
		if err := rows.Scan(&r.ActorKind, &r.ActorUserID, &reason, &before, &after); err != nil {
			t.Fatalf("AssertAudited: scan: %v", err)
		}
		if reason != nil {
			r.Reason = *reason
		}
		for _, f := range []struct {
			raw []byte
			dst *map[string]any
		}{{before, &r.Before}, {after, &r.After}} {
			if f.raw != nil {
				if err := json.Unmarshal(f.raw, f.dst); err != nil {
					t.Fatalf("AssertAudited: decode: %v", err)
				}
			}
		}
		out = append(out, r)
	}
	if err := rows.Err(); err != nil {
		t.Fatalf("AssertAudited: rows: %v", err)
	}
	if len(out) != 1 {
		t.Fatalf("audit rows for %s %s = %d, want exactly 1", action, entityID, len(out))
	}
	return out[0]
}
