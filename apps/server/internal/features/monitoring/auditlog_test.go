package monitoring

import (
	"context"
	"encoding/json"
	"net/netip"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/authz"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/errcodes"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/admin"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/audit"
	"github.com/XYZLZ/MyPark/apps/server/internal/testsupport"
	"github.com/XYZLZ/MyPark/apps/server/internal/transport/http/reqctx"
)

// lotZone is the lot's UTC-4 offset (no daylight saving).
var lotZone = time.FixedZone("AST", -4*3600)

// auditUsers are an admin and a driver of the audit tests.
type auditUsers struct {
	adminID, driverID       int64
	adminPub, driverPub     uuid.UUID
	adminEmail, driverEmail string
}

func (f fixture) auditUsers(t *testing.T) auditUsers {
	t.Helper()
	d := testsupport.SeedDrivers(t, f.db, 2)
	u := auditUsers{adminID: d[0].UserID, adminPub: d[0].PublicID, driverID: d[1].UserID, driverPub: d[1].PublicID}
	if _, err := f.db.Super.Exec(t.Context(), `update users set role = 'admin' where id = $1`, u.adminID); err != nil {
		t.Fatalf("make admin: %v", err)
	}
	u.adminEmail, u.driverEmail = f.userEmail(t, u.adminID), f.userEmail(t, u.driverID)
	return u
}

// auditRow inserts one audit row directly, to control occurred_at. Every row
// carries an ip, so the no-ip test has something to leak.
func (f fixture) auditRow(t *testing.T, at time.Time, kind string, actor *int64, action, entityType, entityID string) {
	t.Helper()
	var et, eid *string
	if entityType != "" {
		et, eid = &entityType, &entityID
	}
	if _, err := f.db.Super.Exec(t.Context(),
		`insert into audit_log (occurred_at, actor_kind, actor_user_id, action, entity_type, entity_id, ip)
		 values ($1, $2, $3, $4, $5, $6, '198.51.100.7')`, at, kind, actor, action, et, eid); err != nil {
		t.Fatalf("insert audit row: %v", err)
	}
}

func (f fixture) listAudit(t *testing.T, p authz.Principal, query string) ([]AuditEntry, string, error) {
	t.Helper()
	q, err := url.ParseQuery(query)
	if err != nil {
		t.Fatal(err)
	}
	flt, err := ParseAuditFilter(q, lotZone)
	if err != nil {
		t.Fatalf("parse filter: %v", err)
	}
	return f.svc.ListAudit(t.Context(), p, flt)
}

// searchedRows returns "<entity_type>|<after>" of every admin.searched row.
func (f fixture) searchedRows(t *testing.T) []string {
	t.Helper()
	rows, err := f.db.Super.Query(t.Context(),
		`select coalesce(entity_type, '') || '|' || after::text from audit_log where action = 'admin.searched' order by id`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var s string
		if err := rows.Scan(&s); err != nil {
			t.Fatal(err)
		}
		out = append(out, s)
	}
	return out
}

func actions(es []AuditEntry) []string {
	out := make([]string, len(es))
	for i, e := range es {
		out[i] = e.Action
	}
	return out
}

func sameStrings(got []string, want ...string) bool {
	if len(got) != len(want) {
		return false
	}
	for i := range got {
		if got[i] != want[i] {
			return false
		}
	}
	return true
}

func TestAuditList_OrderAndCursor(t *testing.T) {
	f := newFixture(t)
	u := f.auditUsers(t)
	base := testNow.Add(-time.Hour)
	for i := range 5 {
		f.auditRow(t, base.Add(time.Duration(i)*time.Minute), "admin", &u.adminID, "lot.updated", "lot", "x")
	}
	// Same instant as the newest row: the larger id comes first.
	f.auditRow(t, base.Add(4*time.Minute), "admin", &u.adminID, "lot.updated", "lot", "tie")

	var seen []string
	cursor, pages := "", 0
	for {
		q := "limit=2"
		if cursor != "" {
			q += "&cursor=" + url.QueryEscape(cursor)
		}
		es, next, err := f.listAudit(t, adminP, q)
		if err != nil {
			t.Fatal(err)
		}
		pages++
		for _, e := range es {
			if strings.Trim(e.ID, "0123456789") == "" {
				t.Errorf("id %q is a bare integer", e.ID)
			}
			seen = append(seen, *e.EntityID)
		}
		if next == "" {
			break
		}
		cursor = next
	}
	if pages != 3 || !sameStrings(seen, "tie", "x", "x", "x", "x", "x") {
		t.Errorf("pages = %d, seen = %v", pages, seen)
	}
	if _, _, err := f.svc.ListAudit(t.Context(), adminP, AuditFilter{Limit: 50, Cursor: "!!"}); err == nil {
		t.Error("a bad cursor was accepted")
	}
}

func TestAuditList_Filters(t *testing.T) {
	f := newFixture(t)
	u := f.auditUsers(t)
	at := testNow.Add(-time.Hour)
	f.auditRow(t, at, "admin", &u.adminID, "reservation.cancelled_by_admin", "reservation", "r1")
	f.auditRow(t, at.Add(time.Second), "admin", &u.adminID, "reservation.cancelledXbyXadmin", "reservation", "r2")
	f.auditRow(t, at.Add(2*time.Second), "user", &u.driverID, "reservation.created", "reservation", "r3")
	f.auditRow(t, at.Add(3*time.Second), "admin", &u.adminID, "user.viewed", "user", u.driverPub.String())

	// The searcher is a third account, so the admin.searched rows an email
	// search writes are not attributed to the account under test.
	searcher := authz.Principal{UserID: u.driverID, Role: authz.RoleAdmin}
	check := func(name, query string, want ...string) {
		t.Helper()
		es, _, err := f.listAudit(t, searcher, query)
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		got := actions(es)
		if len(got) != len(want) {
			t.Fatalf("%s: got %v, want %v", name, got, want)
		}
		for _, w := range want {
			found := false
			for _, g := range got {
				found = found || g == w
			}
			if !found {
				t.Errorf("%s: %q missing from %v", name, w, got)
			}
		}
	}
	allAdmin := []string{"reservation.cancelled_by_admin", "reservation.cancelledXbyXadmin", "user.viewed"}
	check("actor id", "actor="+u.driverPub.String(), "reservation.created")
	check("actor email", "actor="+url.QueryEscape(u.adminEmail), allAdmin...)
	check("actor email case", "actor="+url.QueryEscape(strings.ToUpper(u.adminEmail)), allAdmin...)
	check("unknown email", "actor=nobody%40example.test")
	check("unknown id", "actor="+uuid.NewString())
	check("prefix", "action=reservation.", "reservation.cancelled_by_admin", "reservation.cancelledXbyXadmin", "reservation.created")
	check("underscore is literal", "action=reservation.cancelled_by_", "reservation.cancelled_by_admin")
	check("entity", "entity_type=user&entity_id="+u.driverPub.String(), "user.viewed")
}

func TestAuditList_DayBounds(t *testing.T) {
	f := newFixture(t)
	f.auditRow(t, time.Date(2026, 11, 23, 3, 59, 0, 0, time.UTC), "system", nil, "before.day", "", "")  // 23:59 on the 22nd, local
	f.auditRow(t, time.Date(2026, 11, 23, 4, 0, 0, 0, time.UTC), "system", nil, "first.minute", "", "") // 00:00 local
	f.auditRow(t, time.Date(2026, 11, 24, 3, 59, 0, 0, time.UTC), "system", nil, "last.minute", "", "") // 23:59 local
	f.auditRow(t, time.Date(2026, 11, 24, 4, 0, 0, 0, time.UTC), "system", nil, "after.day", "", "")    // next day
	es, _, err := f.listAudit(t, adminP, "from=2026-11-23&to=2026-11-23")
	if err != nil {
		t.Fatal(err)
	}
	if got := actions(es); !sameStrings(got, "last.minute", "first.minute") {
		t.Errorf("got %v", got)
	}
}

func TestAuditList_ActorEmailOnlyForAdmins(t *testing.T) {
	f := newFixture(t)
	u := f.auditUsers(t)
	at := testNow.Add(-time.Hour)
	f.auditRow(t, at, "user", &u.driverID, "auth.login_succeeded", "", "")
	f.auditRow(t, at.Add(time.Second), "admin", &u.adminID, "lot.updated", "", "")
	f.auditRow(t, at.Add(2*time.Second), "system", nil, "alert.opened", "", "")
	f.auditRow(t, at.Add(3*time.Second), "anonymous", nil, "auth.login_failed", "", "")
	es, _, err := f.listAudit(t, adminP, "")
	if err != nil || len(es) != 4 {
		t.Fatalf("len %d err %v", len(es), err)
	}
	anon, sys, adm, drv := es[0], es[1], es[2], es[3]
	if anon.Actor.Kind != "anonymous" || anon.Actor.ID != nil || anon.Actor.Email != nil {
		t.Errorf("anonymous = %+v", anon.Actor)
	}
	if sys.Actor.Kind != "system" || sys.Actor.ID != nil || sys.Actor.Email != nil {
		t.Errorf("system = %+v", sys.Actor)
	}
	if adm.Actor.Kind != "admin" || adm.Actor.ID == nil || *adm.Actor.ID != u.adminPub ||
		adm.Actor.Email == nil || *adm.Actor.Email != u.adminEmail {
		t.Errorf("admin = %+v", adm.Actor)
	}
	if drv.Actor.Kind != "user" || drv.Actor.ID == nil || *drv.Actor.ID != u.driverPub || drv.Actor.Email != nil {
		t.Errorf("driver = %+v", drv.Actor)
	}
}

func TestAuditList_EmailSearchAudited(t *testing.T) {
	f := newFixture(t)
	u := f.auditUsers(t)
	adm := authz.Principal{UserID: u.adminID, Role: authz.RoleAdmin}
	at := testNow.Add(-time.Hour)
	for i := range 3 {
		f.auditRow(t, at.Add(time.Duration(i)*time.Second), "admin", &u.adminID, "lot.updated", "", "")
	}
	esc := url.QueryEscape(u.adminEmail)
	_, next, err := f.listAudit(t, adm, "limit=1&actor="+esc)
	if err != nil || next == "" {
		t.Fatalf("first page: next %q err %v", next, err)
	}
	want := `audit_log|{"filter": "actor", "query_hash": "` + admin.QueryHash(u.adminEmail) + `"}`
	if rows := f.searchedRows(t); len(rows) != 1 || rows[0] != want {
		t.Fatalf("rows = %v, want [%s]", rows, want)
	}
	var leaked bool
	if err := f.db.Super.QueryRow(t.Context(),
		`select exists (select 1 from audit_log where action = 'admin.searched'
		   and (after::text ilike '%' || $1 || '%' or coalesce(reason, '') ilike '%' || $1 || '%'))`,
		u.adminEmail).Scan(&leaked); err != nil || leaked {
		t.Errorf("email text in the row: %v %v", leaked, err)
	}
	if _, _, err := f.listAudit(t, adm, "limit=1&actor="+esc+"&cursor="+url.QueryEscape(next)); err != nil {
		t.Fatal(err)
	}
	if _, _, err := f.listAudit(t, adm, "actor="+u.adminPub.String()); err != nil {
		t.Fatal(err)
	}
	if got := len(f.searchedRows(t)); got != 1 {
		t.Errorf("admin.searched rows = %d, want 1 (next page and uuid search write none)", got)
	}
}

func TestAuditList_NoIP(t *testing.T) {
	f := newFixture(t)
	u := f.auditUsers(t)
	ctx := reqctx.WithClientIP(t.Context(), netip.MustParseAddr("203.0.113.9"))
	err := f.svc.tx.InTx(ctx, func(ctx context.Context) error {
		uid := u.adminID
		return f.svc.audit.Record(ctx, audit.Entry{Action: audit.LotUpdated, Actor: audit.ActorAdmin, ActorUserID: &uid})
	})
	if err != nil {
		t.Fatal(err)
	}
	var stored bool
	if err := f.db.Super.QueryRow(t.Context(), `select ip is not null from audit_log`).Scan(&stored); err != nil || !stored {
		t.Fatalf("the recorded row has no ip: %v %v", stored, err)
	}
	es, _, err := f.listAudit(t, adminP, "")
	if err != nil || len(es) != 1 {
		t.Fatalf("len %d err %v", len(es), err)
	}
	raw, err := json.Marshal(es)
	if err != nil {
		t.Fatal(err)
	}
	var generic []map[string]any
	if err := json.Unmarshal(raw, &generic); err != nil {
		t.Fatal(err)
	}
	if _, ok := generic[0]["ip"]; ok || strings.Contains(string(raw), "203.0.113.9") {
		t.Errorf("the entry exposes the ip: %s", raw)
	}
}

func TestAuditList_DriverForbidden(t *testing.T) {
	f := newFixture(t)
	_, _, err := f.svc.ListAudit(t.Context(), driverP, AuditFilter{Limit: 50})
	appErr(t, err, errcodes.AuthForbidden)
}
