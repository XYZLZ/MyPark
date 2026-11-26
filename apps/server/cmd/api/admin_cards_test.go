package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/authz"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/admin"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/gate"
	"github.com/XYZLZ/MyPark/apps/server/internal/testsupport"
)

const cardReason = "New hire badge"

type adminCardEnv struct {
	*exitEnv
	admin, driver principal
	entryBarrier  testsupport.TestDevice
}

func newAdminCardEnv(t *testing.T, mods ...func(*deps)) *adminCardEnv {
	t.Helper()
	e := &adminCardEnv{exitEnv: &exitEnv{payEnv: newPayEnv(t, mods...)}}
	e.barrier = e.device(authz.DeviceExitBarrier)
	e.entryBarrier = e.device(authz.DeviceEntryBarrier)
	e.admin = e.mint(userSpec{role: authz.RoleAdmin, status: "active"})
	e.driver = e.mint(userSpec{role: authz.RoleDriver, status: "active", legalOK: true})
	return e
}

func (e *adminCardEnv) call(method, path, token string, body any) (int, map[string]any) {
	e.t.Helper()
	rec := e.serve(jsonReq(method, path, body), token)
	return rec.Code, decodeBody(e.t, rec)
}

func cardBody(uid, holder, code string) map[string]any {
	return map[string]any{"card_uid": uid, "holder_name": holder, "employee_code": code, "reason": cardReason}
}

// register posts a card as the admin and returns the status and body.
func (e *adminCardEnv) register(uid, holder, code string) (int, map[string]any) {
	e.t.Helper()
	return e.call(http.MethodPost, "/v1/admin/employee-cards", e.admin.token, cardBody(uid, holder, code))
}

// mustRegister registers a card and returns its public id.
func (e *adminCardEnv) mustRegister(uid, holder, code string) string {
	e.t.Helper()
	status, body := e.register(uid, holder, code)
	if status != http.StatusCreated {
		e.t.Fatalf("register %s = %d %v", code, status, body)
	}
	return body["data"].(map[string]any)["id"].(string)
}

func (e *adminCardEnv) revoke(id string) (int, map[string]any) {
	e.t.Helper()
	return e.call(http.MethodPost, "/v1/admin/employee-cards/"+id+"/revoke", e.admin.token, map[string]any{"reason": "Badge lost"})
}

// fieldRule returns the rule of the first field error of a 422 body.
func fieldRule(body map[string]any) (field, rule string) {
	d, _ := body["error"].(map[string]any)["details"].(map[string]any)
	fs, _ := d["fields"].([]any)
	if len(fs) == 0 {
		return "", ""
	}
	f, _ := fs[0].(map[string]any)
	field, _ = f["field"].(string)
	rule, _ = f["rule"].(string)
	return field, rule
}

func TestCards_UIDInputs(t *testing.T) {
	e := newAdminCardEnv(t)
	status, body := e.register("04:a3:2b:11", "Ana Pena", "EMP-100")
	data, _ := body["data"].(map[string]any)
	if status != http.StatusCreated || data["status"] != "active" || data["holder_name"] != "Ana Pena" ||
		data["employee_code"] != "EMP-100" || data["revoked_at"] != nil || data["open_stay_id"] != nil {
		t.Fatalf("register = %d %v", status, body)
	}
	if _, has := data["card_uid"]; has {
		t.Error("the answer carries the UID")
	}
	row := testsupport.AssertAudited(t, e.db.Super, "card.registered", data["id"].(string))
	if row.ActorKind != "admin" || row.Reason != cardReason || row.After["card_id"] != data["id"] || row.After["employee_code"] != "EMP-100" {
		t.Errorf("audit = %+v", row)
	}
	var createdBy int64
	if err := e.db.Super.QueryRow(t.Context(), `select created_by from employee_cards where public_id = $1`, data["id"]).Scan(&createdBy); err != nil || createdBy != e.admin.userID {
		t.Errorf("created_by = %d, %v; want the admin %d", createdBy, err, e.admin.userID)
	}

	// The same card typed another way is the same card.
	if status, body := e.register("04A32B11", "Other", "EMP-101"); status != http.StatusConflict || errCode(body) != "card.uid_taken" {
		t.Errorf("same UID, other spelling = %d %v, want 409 card.uid_taken", status, body)
	}
	for name, uid := range map[string]string{
		"too short":   "04A3",
		"not hex":     "ZZZZZZZZ",
		"21 hex":      strings.Repeat("A", 21),
		"empty":       "",
		"short plain": "04:a3:2b",
	} {
		status, body := e.register(uid, "Name", "EMP-102")
		if field, rule := fieldRule(body); status != http.StatusUnprocessableEntity || errCode(body) != "validation.failed" || field != "card_uid" || rule != "pattern" {
			t.Errorf("%s: %d %v, want 422 card_uid pattern", name, status, body)
		}
		if uid != "" && strings.Contains(strings.ToLower(jsonText(t, body)), strings.ToLower(uid)) {
			t.Errorf("%s: the error echoes the UID: %v", name, body)
		}
	}
	// Name and code are trimmed and bounded; a reason is required.
	for name, b := range map[string]map[string]any{
		"blank holder": cardBody("AABBCCDD", "   ", "EMP-103"),
		"long holder":  cardBody("AABBCCDD", strings.Repeat("h", 81), "EMP-103"),
		"blank code":   cardBody("AABBCCDD", "Name", " "),
		"long code":    cardBody("AABBCCDD", "Name", strings.Repeat("c", 21)),
	} {
		if status, body := e.call(http.MethodPost, "/v1/admin/employee-cards", e.admin.token, b); status != http.StatusUnprocessableEntity || errCode(body) != "validation.failed" {
			t.Errorf("%s: %d %v, want 422 validation.failed", name, status, body)
		}
	}
	noReason := cardBody("AABBCCDD", "Name", "EMP-103")
	delete(noReason, "reason")
	if status, body := e.call(http.MethodPost, "/v1/admin/employee-cards", e.admin.token, noReason); status != http.StatusUnprocessableEntity || errCode(body) != "admin.reason_required" {
		t.Errorf("no reason = %d %v", status, body)
	}
	if n := e.count(`select count(*) from employee_cards where employee_code like 'EMP-1__'`); n != 1 {
		t.Errorf("%d cards stored, want only the first", n)
	}
	if n := e.count(`select count(*) from audit_log where action = 'card.registered'`); n != 1 {
		t.Errorf("%d card.registered rows, want 1", n)
	}
	for _, tc := range []struct {
		name, token string
	}{{"driver", e.driver.token}, {"anonymous", ""}} {
		want := http.StatusForbidden
		if tc.token == "" {
			want = http.StatusUnauthorized
		}
		if status, _ := e.call(http.MethodPost, "/v1/admin/employee-cards", tc.token, cardBody("AABBCCDD", "N", "C")); status != want {
			t.Errorf("%s register = %d, want %d", tc.name, status, want)
		}
	}
}

func TestCards_RegisteredCardEnters(t *testing.T) {
	e := newAdminCardEnv(t)
	id := e.mustRegister("7e:1d:5a:90:c3:b2:f4", "Luis Mota", "EMP-200")
	stay := e.openStay(e.entryBarrier, "7e1d5a90c3b2f4")
	if p := e.pass(e.entryBarrier, stay); p.Result != "ack" {
		t.Fatalf("entry pass = %+v", p)
	}
	var cardID string
	if err := e.db.Super.QueryRow(t.Context(),
		`select c.public_id::text from stays s join employee_cards c on c.id = s.employee_card_id where s.public_id = $1`, stay).Scan(&cardID); err != nil || cardID != id {
		t.Fatalf("stay card = %q, %v; want %s", cardID, err, id)
	}
	if n := e.count(`select count(*) from audit_log where action = 'gate.employee_entry' and entity_id = $1`, stay.String()); n != 1 {
		t.Errorf("%d gate.employee_entry rows for the stay, want 1", n)
	}
	// The list shows the open stay.
	status, body := e.call(http.MethodGet, "/v1/admin/employee-cards?q=luis", e.admin.token, nil)
	rows := listData(t, body)
	if status != http.StatusOK || len(rows) != 1 || rows[0].(map[string]any)["open_stay_id"] != stay.String() {
		t.Errorf("list = %d %v, want the card with open stay %s", status, body, stay)
	}
}

func TestCards_RevokeWithOpenStay(t *testing.T) {
	e := newAdminCardEnv(t)
	id := e.mustRegister("7e:1d:5a:90:c3:b2:f4", "Luis Mota", "EMP-200")
	uid := "7e1d5a90c3b2f4"
	stay := e.openStay(e.entryBarrier, uid)
	if p := e.pass(e.entryBarrier, stay); p.Result != "ack" {
		t.Fatalf("entry pass = %+v", p)
	}
	status, body := e.revoke(id)
	data, _ := body["data"].(map[string]any)
	if status != http.StatusOK || data["status"] != "revoked" || data["revoked_at"] != "2026-11-20T12:00:00Z" || data["open_stay_id"] != stay.String() {
		t.Fatalf("revoke = %d %v", status, body)
	}
	row := testsupport.AssertAudited(t, e.db.Super, "card.revoked", id)
	if row.ActorKind != "admin" || row.Reason != "Badge lost" || row.After["status"] != "revoked" || row.After["open_stay"] != true {
		t.Errorf("audit = %+v", row)
	}

	// M2C-21: the car inside may still leave, then the card is refused.
	wantOpen(t, e.exitCred(gate.KindEmployeeCard, uid), stay)
	if got := e.exitPass(stay); got.Result != "ack" {
		t.Fatalf("exit pass = %+v", got)
	}
	wantDeny(t, e.entry(e.entryBarrier, gate.KindEmployeeCard, uid), "gate.credential_invalid")

	// A repeat changes nothing and writes no second row (AssertAudited wants one).
	status, again := e.revoke(id)
	if d, _ := again["data"].(map[string]any); status != http.StatusOK || d["status"] != "revoked" || d["revoked_at"] != data["revoked_at"] {
		t.Errorf("second revoke = %d %v", status, again)
	}
	testsupport.AssertAudited(t, e.db.Super, "card.revoked", id)

	for name, path := range map[string]string{"unknown": uuid.NewString(), "garbage": "not-a-uuid"} {
		status, body := e.call(http.MethodPost, "/v1/admin/employee-cards/"+path+"/revoke", e.admin.token, map[string]any{"reason": cardReason})
		if status != http.StatusNotFound || errCode(body) != "card.not_found" {
			t.Errorf("%s id = %d %v, want 404 card.not_found", name, status, body)
		}
	}
	if status, body := e.call(http.MethodPost, "/v1/admin/employee-cards/"+id+"/revoke", e.admin.token, map[string]any{"reason": " a "}); status != http.StatusUnprocessableEntity || errCode(body) != "admin.reason_required" {
		t.Errorf("short reason = %d %v", status, body)
	}
	if status, _ := e.call(http.MethodPost, "/v1/admin/employee-cards/"+id+"/revoke", e.driver.token, map[string]any{"reason": cardReason}); status != http.StatusForbidden {
		t.Errorf("driver revoke = %d, want 403", status)
	}
}

func TestCards_TakenAcrossLotsAndRevoked(t *testing.T) {
	e := newAdminCardEnv(t)
	id := e.mustRegister("AABBCCDD11", "Ana", "EMP-300")
	if status, _ := e.revoke(id); status != http.StatusOK {
		t.Fatalf("revoke = %d", status)
	}
	if status, body := e.register("aa:bb:cc:dd:11", "Ana again", "EMP-301"); status != http.StatusConflict || errCode(body) != "card.uid_taken" {
		t.Errorf("revoked card's UID = %d %v, want 409 card.uid_taken", status, body)
	}

	// A card of another lot holds its UID too: the hash is unique across lots.
	other := testsupport.SeedSecondLot(t, e.db)
	hash := gate.HashCardUID(e.cfg.CardUIDPepper(), "1122334455")
	if _, err := e.db.Super.Exec(t.Context(),
		`insert into employee_cards (lot_id, card_uid_hash, holder_name, employee_code) values ($1, $2, 'Other lot', 'EMP-900')`, other, hash); err != nil {
		t.Fatal(err)
	}
	if status, body := e.register("11-22-33-44-55", "Clash", "EMP-302"); status != http.StatusConflict || errCode(body) != "card.uid_taken" {
		t.Errorf("other lot's UID = %d %v, want 409 card.uid_taken", status, body)
	}
	if n := e.count(`select count(*) from audit_log where action = 'card.registered'`); n != 1 {
		t.Errorf("%d card.registered rows, want only the first card", n)
	}
	// The other lot's card is not listed here, and its stays are a 404.
	status, body := e.call(http.MethodGet, "/v1/admin/employee-cards", e.admin.token, nil)
	if status != http.StatusOK || len(listData(t, body)) != 1 {
		t.Errorf("list = %d %v, want only this lot's card", status, body)
	}
}

func TestCards_StaysAndSearch(t *testing.T) {
	e := newAdminCardEnv(t)
	id := e.mustRegister("7e1d5a90c3b2f4", "Luis Mota", "EMP-001")
	e.mustRegister("0a0b0c0d0e0f10", "Zed Ruiz", "EMP-100")
	e.mustRegister("0a0b0c0d0e0f11", "Emp Name", "XYZ-1")
	uid := "7e:1d:5a:90:c3:b2:f4"

	// Three complete stays at distinct times (the access token outlives them), oldest first.
	base := e.clk.Now()
	var stays []string
	for i := range 3 {
		e.clk.Set(base.Add(time.Duration(3*i+1) * time.Minute))
		stay := e.openStay(e.entryBarrier, uid)
		if p := e.pass(e.entryBarrier, stay); p.Result != "ack" {
			t.Fatalf("entry pass = %+v", p)
		}
		e.clk.Set(base.Add(time.Duration(3*i+2) * time.Minute))
		wantOpen(t, e.exitCred(gate.KindEmployeeCard, uid), stay)
		if got := e.exitPass(stay); got.Result != "ack" {
			t.Fatalf("exit pass = %+v", got)
		}
		stays = append([]string{stay.String()}, stays...) // newest first
	}

	status, body := e.call(http.MethodGet, "/v1/admin/employee-cards/"+id+"/stays?limit=2", e.admin.token, nil)
	if status != http.StatusOK {
		t.Fatalf("stays = %d %v", status, body)
	}
	rows := listData(t, body)
	if status != http.StatusOK || len(rows) != 2 || rows[0].(map[string]any)["id"] != stays[0] || rows[1].(map[string]any)["id"] != stays[1] {
		t.Fatalf("stays page 1 = %d %v, want %v", status, body, stays[:2])
	}
	for _, r := range rows {
		if r.(map[string]any)["employee_card_id"] != id || r.(map[string]any)["credential_kind"] != "employee_card" {
			t.Errorf("stay row = %v, want this card's", r)
		}
	}
	page, _ := body["meta"].(map[string]any)["page"].(map[string]any)
	next, _ := page["next_cursor"].(string)
	if next == "" {
		t.Fatalf("meta = %v, want a cursor", body["meta"])
	}
	status, body = e.call(http.MethodGet, "/v1/admin/employee-cards/"+id+"/stays?limit=2&cursor="+next, e.admin.token, nil)
	rows = listData(t, body)
	if status != http.StatusOK || len(rows) != 1 || rows[0].(map[string]any)["id"] != stays[2] {
		t.Errorf("stays page 2 = %d %v, want %s", status, body, stays[2])
	}
	// The ticket stay of the fixture is not any card's.
	status, body = e.call(http.MethodGet, "/v1/admin/employee-cards/"+uuid.NewString()+"/stays", e.admin.token, nil)
	if status != http.StatusNotFound || errCode(body) != "card.not_found" {
		t.Errorf("unknown card stays = %d %v", status, body)
	}
	status, body = e.call(http.MethodGet, "/v1/admin/employee-cards/not-a-uuid/stays", e.admin.token, nil)
	if status != http.StatusNotFound || errCode(body) != "card.not_found" {
		t.Errorf("garbage card stays = %d %v", status, body)
	}
	if n := e.count(`select count(*) from audit_log where entity_type = 'employee_card' and action <> 'card.registered'`); n != 0 {
		t.Errorf("%d audit rows after plain stay lists, want none", n)
	}

	// q matches the start of the holder name or the code, case-insensitively.
	status, body = e.call(http.MethodGet, "/v1/admin/employee-cards?q=%20emp-0%20", e.admin.token, nil)
	rows = listData(t, body)
	if status != http.StatusOK || len(rows) != 1 || rows[0].(map[string]any)["id"] != id {
		t.Fatalf("q=emp-0 = %d %v, want only EMP-001", status, body)
	}
	status, body = e.call(http.MethodGet, "/v1/admin/employee-cards?q=EMP", e.admin.token, nil)
	if got := len(listData(t, body)); status != http.StatusOK || got != 3 { // two codes and one holder name
		t.Errorf("q=EMP = %d, %d rows, want 3", status, got)
	}
	status, body = e.call(http.MethodGet, "/v1/admin/employee-cards?q=%25", e.admin.token, nil)
	if got := len(listData(t, body)); status != http.StatusOK || got != 0 {
		t.Errorf("q=%% = %d, %d rows, want 0 (a literal prefix, not a wildcard)", status, got)
	}
	var after string
	if err := e.db.Super.QueryRow(t.Context(),
		`select after::text from audit_log where action = 'admin.searched' and after->>'query_hash' = $1`, admin.QueryHash("emp-0")).Scan(&after); err != nil {
		t.Fatalf("search audit: %v", err)
	}
	if !strings.Contains(after, `"filter": "q"`) {
		t.Errorf("search audit after = %s, want filter q", after)
	}
	var searches string
	if err := e.db.Super.QueryRow(t.Context(),
		`select coalesce(string_agg(to_jsonb(a)::text, ' '), '') from audit_log a where action = 'admin.searched'`).Scan(&searches); err != nil {
		t.Fatal(err)
	}
	for _, typed := range []string{"emp-0", "emp", "%"} {
		if strings.Contains(strings.ToLower(searches), `"`+typed+`"`) {
			t.Errorf("the search audit holds the raw query %q: %s", typed, searches)
		}
	}
	if n := e.count(`select count(*) from audit_log where action = 'admin.searched' and entity_type = 'employee_card'`); n != 3 {
		t.Errorf("%d search rows, want 3 (one per call with q)", n)
	}

	// Filters, paging and validation of the list.
	if status, _ := e.revoke(e.mustRegister("0a0b0c0d0e0f12", "Gone", "EMP-500")); status != http.StatusOK {
		t.Fatal("revoke failed")
	}
	status, body = e.call(http.MethodGet, "/v1/admin/employee-cards?status=revoked", e.admin.token, nil)
	if rows := listData(t, body); status != http.StatusOK || len(rows) != 1 || rows[0].(map[string]any)["holder_name"] != "Gone" {
		t.Errorf("status=revoked = %d %v", status, body)
	}
	status, body = e.call(http.MethodGet, "/v1/admin/employee-cards?limit=2", e.admin.token, nil)
	meta, _ := body["meta"].(map[string]any)["page"].(map[string]any)
	cursor, _ := meta["next_cursor"].(string)
	first := listData(t, body)
	status2, body2 := e.call(http.MethodGet, "/v1/admin/employee-cards?limit=10&cursor="+cursor, e.admin.token, nil)
	if status != http.StatusOK || status2 != http.StatusOK || len(first) != 2 || len(listData(t, body2)) != 2 || cursor == "" {
		t.Errorf("paging = %d/%d, %d then %d rows, cursor %q; want 2 then 2", status, status2, len(first), len(listData(t, body2)), cursor)
	}
	for _, q := range []string{"status=gone", "cursor=!!", "limit=0", "q=" + strings.Repeat("a", 101), "q=a%01b"} {
		if status, body := e.call(http.MethodGet, "/v1/admin/employee-cards?"+q, e.admin.token, nil); status != http.StatusUnprocessableEntity || errCode(body) != "validation.failed" {
			t.Errorf("%s = %d %v, want 422 validation.failed", q, status, body)
		}
	}
	if status, _ := e.call(http.MethodGet, "/v1/admin/employee-cards", e.driver.token, nil); status != http.StatusForbidden {
		t.Errorf("driver list = %d, want 403", status)
	}
}

// waitBlocked polls until n backends of the test database wait on a lock.
func (e *adminCardEnv) waitBlocked(n int64) {
	e.t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for time.Now().Before(deadline) {
		if e.count(`select count(*) from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`) >= n {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	e.t.Fatalf("timed out waiting for %d blocked backends", n)
}

// A revoke that arrives while an entry of the same card is between its card
// read and its lot lock must wait for the entry, then see its stay (review
// fix): the entry is admitted, and the revoke reports the open stay.
func TestCards_RevokeWaitsForRacingEntry(t *testing.T) {
	e := newAdminCardEnv(t)
	id := e.mustRegister("7e:1d:5a:90:c3:b2:f4", "Luis Mota", "EMP-200")
	uid := "7e1d5a90c3b2f4"

	// Hold the lot lock: the entry reads the card, then stops at the lot.
	hold, err := e.db.Super.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = hold.Rollback(t.Context()) }()
	if _, err := hold.Exec(t.Context(), `select 1 from lot_occupancy where lot_id = $1 for update`, e.lotID); err != nil {
		t.Fatal(err)
	}
	entryRec := make(chan *httptest.ResponseRecorder, 1)
	go func() {
		entryRec <- e.send(e.entryBarrier, e.eventBody(uuid.New(), "entry.credential_presented",
			map[string]any{"kind": gate.KindEmployeeCard, "value": uid}))
	}()
	e.waitBlocked(1)
	revokeRes := make(chan map[string]any, 1)
	go func() {
		rec := e.serve(jsonReq(http.MethodPost, "/v1/admin/employee-cards/"+id+"/revoke", map[string]any{"reason": "Badge lost"}), e.admin.token)
		revokeRes <- decodeBody(t, rec)
	}()
	e.waitBlocked(2) // the revoke waits for the card the entry holds
	if err := hold.Commit(t.Context()); err != nil {
		t.Fatal(err)
	}
	got := entryOf(t, <-entryRec)
	if got.Result != "open" || got.StayID == nil {
		t.Fatalf("entry = %+v, want open", got)
	}
	body := <-revokeRes
	data, _ := body["data"].(map[string]any)
	if data["status"] != "revoked" || data["open_stay_id"] != got.StayID.String() {
		t.Fatalf("revoke = %v, want revoked with open stay %s", body, got.StayID)
	}
	row := testsupport.AssertAudited(t, e.db.Super, "card.revoked", id)
	if row.After["open_stay"] != true {
		t.Errorf("audit = %+v, want open_stay true", row)
	}
	wantDeny(t, e.entry(e.entryBarrier, gate.KindEmployeeCard, uid), "gate.credential_invalid")
}
