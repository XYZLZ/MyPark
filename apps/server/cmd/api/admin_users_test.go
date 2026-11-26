package main

import (
	"fmt"
	"net/http"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/authz"
	"github.com/XYZLZ/MyPark/apps/server/internal/testsupport"
)

// adminUsersEnv is the production handler over the seeded pilot lot with one
// admin signed in. Its users are inserted straight into the database, newest
// last, one minute apart.
type adminUsersEnv struct {
	*rsvEnv
	admin principal
	seq   int
}

func newAdminUsersEnv(t *testing.T) *adminUsersEnv {
	t.Helper()
	e := &adminUsersEnv{rsvEnv: newRsvEnv(t)}
	e.admin = e.mint(userSpec{role: authz.RoleAdmin, status: "active"})
	return e
}

// userRow describes a user to insert. Empty fields take a default.
type userRow struct {
	first, last, email, role, status, publicID string
}

// insertUser adds a user created after the previous one and returns its
// internal and public ids. A deleted one is stored as account deletion leaves
// it: a placeholder email, no password, the name "deleted".
func (e *adminUsersEnv) insertUser(u userRow) (int64, string) {
	e.t.Helper()
	e.seq++
	if u.role == "" {
		u.role = "driver"
	}
	if u.status == "" {
		u.status = "active"
	}
	if u.first == "" {
		u.first = "First"
	}
	if u.last == "" {
		u.last = "Last"
	}
	if u.email == "" {
		u.email = fmt.Sprintf("user%d@example.test", e.seq)
	}
	var hash, deletedAt, publicID any
	if u.status == "deleted" {
		u.first, u.last = "deleted", "deleted"
		deletedAt = e.clk.Now()
	} else {
		hash = "not-a-real-hash"
	}
	if u.publicID != "" {
		publicID = u.publicID
	}
	var id int64
	var pub string
	err := e.db.Super.QueryRow(e.t.Context(), `
		insert into users (public_id, email, password_hash, first_name, last_name, role, status, locale, deleted_at, created_at, updated_at)
		values (coalesce($1::uuid, uuidv7()), $2, $3, $4, $5, $6, $7, 'es-DO', $8, $9, $9)
		returning id, public_id::text`,
		publicID, u.email, hash, u.first, u.last, u.role, u.status, deletedAt,
		e.clk.Now().Add(-time.Duration(1000-e.seq)*time.Minute)).Scan(&id, &pub)
	if err != nil {
		e.t.Fatalf("insert user %+v: %v", u, err)
	}
	return id, pub
}

func (e *adminUsersEnv) get(path string) (int, map[string]any) {
	e.t.Helper()
	rec := e.serve(jsonReq(http.MethodGet, path, nil), e.admin.token)
	return rec.Code, decodeBody(e.t, rec)
}

// userNames returns "first last" of every row of a list answer, in order.
func userNames(t *testing.T, body map[string]any) []string {
	t.Helper()
	var out []string
	for _, r := range listData(t, body) {
		m := r.(map[string]any)
		out = append(out, m["first_name"].(string)+" "+m["last_name"].(string))
	}
	return out
}

func sameNames(got []string, want ...string) bool {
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

func TestUsers_ListDefaults(t *testing.T) {
	e := newAdminUsersEnv(t)
	e.insertUser(userRow{first: "Ana", last: "Active"})
	e.insertUser(userRow{first: "Sam", last: "Suspended", status: "suspended"})
	e.insertUser(userRow{first: "Pia", last: "Pending", status: "pending_verification"})
	e.insertUser(userRow{first: "Gone", status: "deleted"})
	e.insertUser(userRow{first: "Ada", last: "Admin", role: "admin"})

	// Newest first, drivers only, no deleted account.
	code, body := e.get("/v1/admin/users")
	if code != http.StatusOK || !sameNames(userNames(t, body), "Pia Pending", "Sam Suspended", "Ana Active") {
		t.Fatalf("default list = %d %v, want the 3 live drivers newest first", code, userNames(t, body))
	}
	row := listData(t, body)[2].(map[string]any)
	if row["role"] != "driver" || row["status"] != "active" || row["email"] == nil || row["id"] == nil || row["created_at"] == nil {
		t.Errorf("row = %v", row)
	}
	if _, has := row["password_hash"]; has {
		t.Error("the row carries password data")
	}

	// status=deleted lists the deleted account, and its email is null.
	code, body = e.get("/v1/admin/users?status=deleted")
	rows := listData(t, body)
	if code != http.StatusOK || len(rows) != 1 {
		t.Fatalf("deleted list = %d %v", code, body)
	}
	if m := rows[0].(map[string]any); m["email"] != nil || m["status"] != "deleted" {
		t.Errorf("deleted row = %v, want status deleted and email null", m)
	}
	if strings.Contains(jsonText(t, body), "deleted.invalid") {
		t.Error("the stored placeholder email is exposed")
	}

	// role=admin lists the admins: the invited one and the signed-in one.
	code, body = e.get("/v1/admin/users?role=admin")
	if code != http.StatusOK || len(listData(t, body)) != 2 || !strings.Contains(strings.Join(userNames(t, body), "|"), "Ada Admin") {
		t.Errorf("admin list = %d %v", code, userNames(t, body))
	}
	// A status filter narrows within the role.
	code, body = e.get("/v1/admin/users?status=suspended")
	if code != http.StatusOK || !sameNames(userNames(t, body), "Sam Suspended") {
		t.Errorf("suspended list = %d %v", code, userNames(t, body))
	}

	// Anything else is a 422 oneof.
	for _, q := range []string{"role=staff", "role=Driver", "status=banned", "status=Active"} {
		code, body := e.get("/v1/admin/users?" + q)
		name, _, _ := strings.Cut(q, "=")
		if f, rule := fieldRule(body); code != http.StatusUnprocessableEntity || f != name || rule != "oneof" {
			t.Errorf("%s = %d %v, want 422 %s oneof", q, code, body, name)
		}
	}
	if n := e.superCount(`select count(*) from audit_log where action = 'admin.searched'`); n != 0 {
		t.Errorf("%d admin.searched rows after searchless lists, want 0", n)
	}
}

func TestUsers_SearchInputs(t *testing.T) {
	e := newAdminUsersEnv(t)
	e.insertUser(userRow{first: "María", last: "Pérez", email: "mp1@example.test"})
	e.insertUser(userRow{first: "Lola", last: "50% Off", email: "lola@example.test"})
	e.insertUser(userRow{first: "Tom", last: "500 Wide", email: "tom@example.test"})
	e.insertUser(userRow{first: "a_b", last: "Under", email: "under@example.test"})
	e.insertUser(userRow{first: "axb", last: "Plain", email: "plain@example.test"})
	const pub = "abcdef12-3456-7000-8000-0123456789ab"
	e.insertUser(userRow{first: "Hex", last: "Finder", email: "zz9@example.test", publicID: pub})
	e.insertUser(userRow{first: "Mail", last: "Only", email: "Wanda.Mail@Example.test"})

	search := func(q string) (int, map[string]any) {
		e.t.Helper()
		return e.get("/v1/admin/users?q=" + strings.NewReplacer(" ", "%20", "%", "%25", "_", "%5F").Replace(q))
	}
	for _, tc := range []struct {
		name, q string
		want    []string
	}{
		{"trimmed and lower-cased", " mar ", []string{"María Pérez"}},
		{"accents are not folded", "maria", nil},
		{"upper case", "MAR", []string{"María Pérez"}},
		{"last name", "pér", []string{"María Pérez"}},
		{"percent is literal", "50%", []string{"Lola 50% Off"}},
		{"underscore is literal", "a_b", []string{"a_b Under"}},
		{"email prefix", "wanda.m", []string{"Mail Only"}},
		{"email match is not infix", "anda.mail", []string{}},
		{"upper-case uuid prefix", strings.ToUpper(pub[:13]), []string{"Hex Finder"}},
		{"full uuid", pub, []string{"Hex Finder"}},
		{"no match", "zzzz", []string{}},
	} {
		code, body := search(tc.q)
		if tc.want == nil {
			tc.want = []string{}
		}
		if code != http.StatusOK || !sameNames(userNames(t, body), tc.want...) {
			t.Errorf("%s: q=%q = %d %v, want %v", tc.name, tc.q, code, userNames(t, body), tc.want)
		}
	}
	// A literal percent sign matches a name that starts with it.
	e.insertUser(userRow{first: "%star", last: "Pct", email: "pct@example.test"})
	if code, body := search("%"); code != http.StatusOK || !sameNames(userNames(t, body), "%star Pct") {
		t.Errorf("q=%%: %d %v, want only the name starting with a percent", code, userNames(t, body))
	}

	// 100 characters pass, 101 are a 422 max.
	if code, _ := search(strings.Repeat("x", 100)); code != http.StatusOK {
		t.Errorf("100-char q = %d, want 200", code)
	}
	code, body := search(strings.Repeat("x", 101))
	if f, rule := fieldRule(body); code != http.StatusUnprocessableEntity || f != "q" || rule != "max" {
		t.Errorf("101-char q = %d %v, want 422 q max", code, body)
	}
	if code, body := e.get("/v1/admin/users?q=a%0Ab"); code != http.StatusUnprocessableEntity {
		t.Errorf("control character q = %d %v, want 422", code, body)
	}

	// One admin.searched per accepted search, with a hash and no typed text.
	rows, err := e.db.Super.Query(t.Context(),
		`select entity_type, entity_id, actor_kind, after::text from audit_log where action = 'admin.searched'`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	hash := regexp.MustCompile(`"query_hash": ?"[0-9a-f]{12}"`)
	var n int
	for rows.Next() {
		var typ, actor, after string
		var entity *string
		if err := rows.Scan(&typ, &entity, &actor, &after); err != nil {
			t.Fatal(err)
		}
		n++
		if typ != "user" || entity != nil || actor != "admin" || !hash.MatchString(after) || !strings.Contains(after, `"filter": "q"`) && !strings.Contains(after, `"filter":"q"`) {
			t.Errorf("audit row = %s %v %s %s", typ, entity, actor, after)
		}
		for _, typed := range []string{"mar", "wanda", "50", "a_b", "abcdef", "xxxx"} {
			if strings.Contains(strings.ToLower(after), typed) {
				t.Errorf("audit row %s holds the typed text %q", after, typed)
			}
		}
	}
	// 11 table rows, the % search and the 100-char search.
	if n != 13 {
		t.Errorf("%d admin.searched rows, want 13 (one per accepted search)", n)
	}
}

func TestUsers_DetailAudited(t *testing.T) {
	e := newAdminUsersEnv(t)
	d := testsupport.SeedDrivers(t, e.db, 1)[0]
	// A second, deleted vehicle is not listed.
	if _, err := e.db.Super.Exec(t.Context(),
		`insert into vehicles (user_id, plate_normalized, plate_display, make, model, color, deleted_at)
		 values ($1, 'OLD1', 'OLD 1', 'Kia', 'Rio', 'Rojo', now())`, d.UserID); err != nil {
		t.Fatal(err)
	}
	if _, err := e.db.Super.Exec(t.Context(),
		`update users set phone = '+18095550123', reservation_blocked_until = $2 where id = $1`,
		d.UserID, rsvNow.Add(2*time.Hour)); err != nil {
		t.Fatal(err)
	}
	// 21 finished reservations, then the active one last: the newest.
	arrival := time.Date(2026, 12, 2, 8, 0, 0, 0, time.UTC)
	for i := range 21 {
		e.seedRes(d, "completed", arrival.Add(time.Duration(i)*time.Hour))
	}
	active := e.seedRes(d, "confirmed", arrival.Add(48*time.Hour))

	code, body := e.get("/v1/admin/users/" + d.PublicID.String())
	data, _ := body["data"].(map[string]any)
	if code != http.StatusOK || data["id"] != d.PublicID.String() || data["role"] != "driver" || data["status"] != "active" ||
		data["phone"] != "+18095550123" || data["locale"] != "en" || data["email_verified_at"] == nil ||
		data["reservation_blocked_until"] != "2026-12-01T15:58:10Z" || data["active_reservation_id"] != active.String() {
		t.Fatalf("detail = %d %v", code, body)
	}
	vehicles, _ := data["vehicles"].([]any)
	if len(vehicles) != 1 || vehicles[0].(map[string]any)["id"] != d.VehicleID.String() ||
		vehicles[0].(map[string]any)["make"] != "Toyota" || vehicles[0].(map[string]any)["plate_display"] == nil {
		t.Errorf("vehicles = %v, want the one live vehicle", vehicles)
	}
	rs, _ := data["reservations"].([]any)
	if len(rs) != 20 || rs[0].(map[string]any)["id"] != active.String() || rs[0].(map[string]any)["status"] != "confirmed" {
		t.Errorf("%d reservations, first %v; want 20, newest first", len(rs), rs[0])
	}
	if text := strings.ToLower(jsonText(t, body)); strings.Contains(text, "password") || strings.Contains(text, "hash") {
		t.Errorf("the detail carries password data: %s", text)
	}
	row := testsupport.AssertAudited(t, e.db.Super, "user.viewed", d.PublicID.String())
	if row.ActorKind != "admin" || row.ActorUserID == nil || *row.ActorUserID != e.admin.userID {
		t.Errorf("audit = %+v", row)
	}

	// A deleted account has no email and no phone.
	_, gone := e.insertUser(userRow{status: "deleted"})
	code, body = e.get("/v1/admin/users/" + gone)
	data, _ = body["data"].(map[string]any)
	if code != http.StatusOK || data["email"] != nil || data["phone"] != nil || data["status"] != "deleted" || data["active_reservation_id"] != nil {
		t.Errorf("deleted detail = %d %v", code, body)
	}

	// Garbage and unknown ids are the same 404, and neither is audited.
	before := e.superCount(`select count(*) from audit_log where action = 'user.viewed'`)
	var first map[string]any
	for _, id := range []string{"not-a-uuid", "00000000-0000-0000-0000-000000000000", "0195b3a0-0000-7000-8000-000000000000"} {
		code, body := e.get("/v1/admin/users/" + id)
		if code != http.StatusNotFound || errCode(body) != "user.not_found" {
			t.Errorf("%s = %d %v, want 404 user.not_found", id, code, body)
		}
		errBody, _ := body["error"].(map[string]any)
		delete(errBody, "request_id")
		if first == nil {
			first = errBody
		} else if fmt.Sprint(first) != fmt.Sprint(errBody) {
			t.Errorf("%s answers %v, want the same as %v", id, errBody, first)
		}
	}
	if n := e.superCount(`select count(*) from audit_log where action = 'user.viewed'`); n != before {
		t.Errorf("a 404 wrote %d user.viewed rows", n-before)
	}

	// A block that ended is not shown. The clock moves, so a new token signs in.
	e.clk.Set(rsvNow.Add(3 * time.Hour))
	e.admin.token = e.mint(userSpec{role: authz.RoleAdmin, status: "active"}).token
	_, body = e.get("/v1/admin/users/" + d.PublicID.String())
	if data, _ := body["data"].(map[string]any); data["reservation_blocked_until"] != nil {
		t.Errorf("an ended block is shown: %v", data["reservation_blocked_until"])
	}
}

func TestUsers_Pagination(t *testing.T) {
	e := newAdminUsersEnv(t)
	e.insertUser(userRow{first: "One"})
	e.insertUser(userRow{first: "Two"})
	e.insertUser(userRow{first: "Three"})

	code, body := e.get("/v1/admin/users?limit=2")
	next, _ := field(body, "meta.page.next_cursor").(string)
	if code != http.StatusOK || !sameNames(userNames(t, body), "Three Last", "Two Last") || next == "" {
		t.Fatalf("page 1 = %d %v next %q", code, userNames(t, body), next)
	}
	code, body = e.get("/v1/admin/users?limit=2&cursor=" + next)
	if code != http.StatusOK || !sameNames(userNames(t, body), "One Last") || field(body, "meta.page.next_cursor") != nil {
		t.Fatalf("page 2 = %d %v meta %v", code, userNames(t, body), body["meta"])
	}
	for _, c := range []string{"garbage", "bm90LWEtY3Vyc29y"} {
		code, body := e.get("/v1/admin/users?cursor=" + c)
		if f, rule := fieldRule(body); code != http.StatusUnprocessableEntity || f != "cursor" || rule != "cursor" {
			t.Errorf("cursor %q = %d %v, want 422 cursor", c, code, body)
		}
	}
	for _, q := range []string{"limit=0", "limit=101", "limit=x"} {
		if code, _ := e.get("/v1/admin/users?" + q); code != http.StatusUnprocessableEntity {
			t.Errorf("%s = %d, want 422", q, code)
		}
	}
}

// superCount runs a count query as the superuser: the app role cannot read the
// audit log.
func (e *adminUsersEnv) superCount(query string, args ...any) int {
	e.t.Helper()
	var n int
	if err := e.db.Super.QueryRow(e.t.Context(), query, args...).Scan(&n); err != nil {
		e.t.Fatalf("count: %v", err)
	}
	return n
}
