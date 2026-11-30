package main

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/XYZLZ/MyPark/apps/server/internal/testsupport"
)

const (
	passesPath  = "/v1/admin/desk/overflow-passes"
	passReason  = "Lot is full, sending the driver north"
	voidReason  = "Issued to the wrong plate"
	lotMidnight = "2026-11-21T04:00:00Z" // the next lot-local midnight after the fake clock (2026-11-20 08:00 lot time)
)

// passAdmin is an admin on the device env with a place to send drivers to.
type passAdmin struct {
	stayAdmin
	e *deviceEnv
}

func newPassAdmin(e *deviceEnv) passAdmin { return passAdmin{stayAdmin: newStayAdmin(e.apiEnv), e: e} }

// place creates a live place and returns its answer.
func (a passAdmin) place(name string, capacity int, extra map[string]any) map[string]any {
	a.e.t.Helper()
	code, body := a.do(http.MethodPost, placesPath, placeBody(name, map[string]any{"capacity": capacity, "reason": passReason, "active": true}))
	if code != http.StatusCreated {
		a.e.t.Fatalf("create place = %d %v", code, body)
	}
	id := field(body, "data.id").(string)
	if len(extra) > 0 { // PATCH is a full replacement
		pb := placeBody(name, map[string]any{"capacity": capacity})
		for k, v := range extra {
			pb[k] = v
		}
		if c, b := a.do(http.MethodPatch, placesPath+"/"+id, pb); c != http.StatusOK {
			a.e.t.Fatalf("patch place = %d %v", c, b)
		}
	}
	return body["data"].(map[string]any)
}

func passBody(placeID string, extra map[string]any) map[string]any {
	b := map[string]any{"place_id": placeID, "plate": "a-123456", "delivery": "print", "reason": passReason}
	for k, v := range extra {
		b[k] = v
	}
	return b
}

func (a passAdmin) issue(body map[string]any) (int, map[string]any) {
	a.e.t.Helper()
	return a.do(http.MethodPost, passesPath, body)
}

// seed inserts a pass in a given state straight into the table (a car that is
// already inside, or a pass of yesterday).
func (a passAdmin) seed(placeID, status string, issuedAt, expiresAt time.Time) string {
	a.e.t.Helper()
	var hash [32]byte
	_, _ = rand.Read(hash[:])
	by := a.p.userID
	var in, out, void *time.Time
	if status == "inside" || status == "exited" {
		in = &issuedAt
	}
	if status == "exited" {
		out = &expiresAt
	}
	if status == "void" {
		void = &issuedAt
	}
	byIf := func(t *time.Time) *int64 {
		if t == nil {
			return nil
		}
		return &by
	}
	var id string
	err := a.e.db.Super.QueryRow(a.e.t.Context(), `
		insert into overflow_passes (place_id, lot_id, plate_display, code_hash, delivery, status, issued_by, issued_at, expires_at,
		                             updated_at, checked_in_at, checked_in_by, checked_out_at, checked_out_by, voided_at, voided_by)
		select id, lot_id, 'Z-9', $2, 'print', $3, $4, $5, $6, $5, $7, $8, $9, $10, $11, $12
		from overflow_places where public_id = $1 returning public_id::text`,
		placeID, hash[:], status, by, issuedAt, expiresAt, in, byIf(in), out, byIf(out), void, byIf(void)).Scan(&id)
	if err != nil {
		a.e.t.Fatalf("seed %s pass: %v", status, err)
	}
	return id
}

func (a passAdmin) counts(placeID string) (inside, today int) {
	a.e.t.Helper()
	code, body := a.do(http.MethodGet, placesPath, nil)
	if code != http.StatusOK {
		a.e.t.Fatalf("list places = %d %v", code, body)
	}
	for _, r := range body["data"].([]any) {
		if m := r.(map[string]any); m["id"] == placeID {
			return int(m["inside"].(float64)), int(m["issued_today"].(float64))
		}
	}
	a.e.t.Fatalf("place %s not listed", placeID)
	return 0, 0
}

func TestIssuePass_EmailAndPrint(t *testing.T) {
	e := newDeviceEnv(t)
	a := newPassAdmin(e)
	place := a.place("Parqueo Norte", 5, nil)
	placeID := place["id"].(string)

	code, body := a.issue(passBody(placeID, map[string]any{"delivery": "email", "email": "Walkin@Example.com", "locale": "en"}))
	if code != http.StatusCreated {
		t.Fatalf("issue = %d %v, want 201", code, body)
	}
	pass, _ := field(body, "data.pass_code").(string)
	if len(pass) != 16 || strings.Trim(pass, "0123456789ABCDEFGHJKMNPQRSTVWXYZ") != "" {
		t.Fatalf("pass_code = %q, want 16 Crockford characters", pass)
	}
	passID := field(body, "data.pass.id").(string)
	for path, want := range map[string]any{
		"data.pass.status": "issued", "data.pass.delivery": "email", "data.pass.place_id": placeID,
		"data.pass.plate_display": "a-123456", "data.pass.expires_at": lotMidnight, "data.pass.checked_in_at": nil,
		"data.pass.checked_out_at": nil, "data.pass.voided_at": nil, "data.pass.issued_by.id": a.p.public.String(),
		"data.place.id": placeID, "data.place.inside": float64(0), "data.place.issued_today": float64(1),
	} {
		if got := field(body, path); got != want {
			t.Errorf("%s = %v, want %v", path, got, want)
		}
	}

	var hash []byte
	var expires time.Time
	if err := e.db.Super.QueryRow(t.Context(), `select code_hash, expires_at from overflow_passes where public_id = $1`, passID).Scan(&hash, &expires); err != nil {
		t.Fatal(err)
	}
	if want := sha256.Sum256([]byte(pass)); string(hash) != string(want[:]) {
		t.Errorf("code_hash = %x, want sha256 of the code", hash)
	}
	if !expires.Equal(time.Date(2026, 11, 21, 4, 0, 0, 0, time.UTC)) {
		t.Errorf("expires_at = %v, want the next lot midnight %s", expires, lotMidnight)
	}
	if n := e.count(`select count(*) from overflow_passes where to_jsonb(overflow_passes)::text ~* $1`, "walkin|"+pass); n != 0 {
		t.Errorf("pass rows holding the email or the code = %d, want 0", n)
	}

	var (
		template, locale, to, dedupe string
		raw                          []byte
		payload                      map[string]string
	)
	if err := e.db.Super.QueryRow(t.Context(), `select template, locale, to_address, dedupe_key, payload from outbox_messages where template = 'overflow_pass'`).
		Scan(&template, &locale, &to, &dedupe, &raw); err != nil {
		t.Fatalf("outbox: %v", err)
	}
	if err := json.Unmarshal(raw, &payload); err != nil {
		t.Fatal(err)
	}
	want := map[string]string{
		"code": groupedCode(pass), "qr_token": "MPPASS:" + pass, "place_name": "Parqueo Norte", "place_address": "Calle El Conde 55",
		"place_map_url": place["map_url"].(string), "plate_display": "a-123456", "expires_at": "2026-11-20 23:59",
	}
	if locale != "en" || to != "walkin@example.com" || dedupe != "overflow_pass:"+passID || !reflect.DeepEqual(payload, want) {
		t.Errorf("outbox = %s %s to %s key %s payload %v, want en walkin@example.com key overflow_pass:%s payload %v", template, locale, to, dedupe, payload, passID, want)
	}

	row := testsupport.AssertAudited(t, e.db.Super, "overflow_pass.issued", passID)
	if row.ActorKind != "admin" || row.ActorUserID == nil || *row.ActorUserID != a.p.userID || row.Reason != passReason || row.Before != nil ||
		row.After["place_id"] != placeID || row.After["delivery"] != "email" {
		t.Errorf("audit = %+v, want admin, the reason, after with place_id and delivery", row)
	}
	if n := e.count(`select count(*) from audit_log
		where coalesce(before::text, '') || coalesce(after::text, '') || coalesce(reason, '') ~* '@example|walkin|a-123456|a123456'
		   or coalesce(before::text, '') || coalesce(after::text, '') like '%' || $1 || '%'`, pass); n != 0 {
		t.Errorf("audit rows holding the email, plate or code = %d, want 0", n)
	}

	// Print ignores any email: a second pass, no outbox row, nothing stored.
	code, body = a.issue(passBody(placeID, map[string]any{"delivery": "print", "email": "print-only@example.com", "plate": "b-777"}))
	if code != http.StatusCreated || len(field(body, "data.pass_code").(string)) != 16 {
		t.Fatalf("print issue = %d %v, want 201 with a code", code, body)
	}
	if n := e.count(`select count(*) from outbox_messages where template = 'overflow_pass'`); n != 1 {
		t.Errorf("overflow_pass outbox rows = %d, want only the emailed pass", n)
	}
	if n := e.count(`select count(*) from outbox_messages where to_address like 'print-only%'`); n != 0 {
		t.Errorf("outbox rows for the print email = %d, want 0", n)
	}
	if n := e.count(`select count(*) from overflow_passes where to_jsonb(overflow_passes)::text ~* 'print-only'`); n != 0 {
		t.Errorf("pass rows holding the print email = %d, want 0", n)
	}
	if _, today := a.counts(placeID); today != 2 {
		t.Errorf("issued_today = %d, want 2", today)
	}
}

func TestIssuePass_Validation(t *testing.T) {
	e := newDeviceEnv(t)
	a := newPassAdmin(e)
	placeID := a.place("Parqueo Norte", 5, nil)["id"].(string)
	for name, tc := range map[string]struct {
		extra       map[string]any
		field, rule string
	}{
		"bad delivery":   {map[string]any{"delivery": "fax"}, "delivery", "oneof"},
		"email required": {map[string]any{"delivery": "email"}, "email", "required"},
		"bad email":      {map[string]any{"delivery": "email", "email": "nope"}, "email", "email"},
		"bad locale":     {map[string]any{"locale": "fr"}, "locale", "oneof"},
		"bad plate":      {map[string]any{"plate": "A!"}, "plate", "plate"},
		"bad place id":   {map[string]any{"place_id": "nope"}, "place_id", "uuid"},
	} {
		code, body := a.issue(passBody(placeID, tc.extra))
		if code != http.StatusUnprocessableEntity {
			t.Errorf("%s = %d %v, want 422", name, code, body)
			continue
		}
		if f, r := fieldRule(body); f != tc.field || (tc.rule != "" && r != tc.rule) {
			t.Errorf("%s field/rule = %s/%s, want %s/%s", name, f, r, tc.field, tc.rule)
		}
	}
	// The reason is checked first, and that refusal has no field list.
	code, body := a.issue(passBody(placeID, map[string]any{"reason": "no", "plate": "A!"}))
	if code != http.StatusUnprocessableEntity || errCode(body) != "admin.reason_required" {
		t.Errorf("short reason = %d %v, want 422 admin.reason_required", code, body)
	}
	if code, body = a.issue(passBody(placeID, map[string]any{"vehicle_id": "x"})); code != http.StatusUnprocessableEntity {
		t.Errorf("unknown field = %d %v, want 422", code, body)
	}
	if n := e.count(`select count(*) from overflow_passes`); n != 0 {
		t.Errorf("passes after refusals = %d, want 0", n)
	}
}

// Capacity 2: a car inside since yesterday and a pass issued today use it; a
// pass of yesterday that expired, a void one and an exited one do not.
func TestIssuePass_CapacityCountsInsideAndTodaysIssued(t *testing.T) {
	e := newDeviceEnv(t)
	a := newPassAdmin(e)
	placeID := a.place("Parqueo Norte", 2, nil)["id"].(string)
	now := e.clk.Now()
	yesterday := now.Add(-24 * time.Hour)
	a.seed(placeID, "inside", yesterday, yesterday.Add(12*time.Hour))
	a.seed(placeID, "issued", yesterday, now.Add(-time.Hour)) // expired
	a.seed(placeID, "void", now.Add(-time.Hour), now.Add(time.Hour))
	a.seed(placeID, "exited", now.Add(-time.Hour), now.Add(time.Hour))
	if inside, today := a.counts(placeID); inside != 1 || today != 1 {
		t.Fatalf("counts = inside %d issued_today %d, want 1 and 1", inside, today)
	}

	if code, body := a.issue(passBody(placeID, nil)); code != http.StatusCreated {
		t.Fatalf("first issue = %d %v, want 201", code, body)
	}
	code, body := a.issue(passBody(placeID, map[string]any{"plate": "b-1"}))
	if code != http.StatusConflict || errCode(body) != "overflow_pass.place_full" || field(body, "error.details.capacity") != float64(2) {
		t.Fatalf("second issue = %d %v, want 409 overflow_pass.place_full {capacity: 2}", code, body)
	}
	if n := e.count(`select count(*) from overflow_passes where plate_display = 'b-1'`); n != 0 {
		t.Errorf("refused pass rows = %d, want 0", n)
	}
	if n := e.count(`select count(*) from audit_log where action = 'overflow_pass.issued'`); n != 1 {
		t.Errorf("issued audit rows = %d, want only the first", n)
	}
	// An issued pass stops counting at its expiry.
	e.clk.Set(time.Date(2026, 11, 21, 4, 0, 1, 0, time.UTC))
	b := newPassAdmin(e)
	if inside, today := b.counts(placeID); inside != 1 || today != 1 {
		t.Errorf("counts after midnight = inside %d issued_today %d, want 1 and 1", inside, today)
	}
}

func TestIssuePass_PlaceUnavailable(t *testing.T) {
	e := newDeviceEnv(t)
	a := newPassAdmin(e)
	inactive := a.place("Parqueo Inactivo", 5, map[string]any{"active": false})["id"].(string)
	retired := a.place("Parqueo Retirado", 5, nil)["id"].(string)
	if code, body := a.do(http.MethodPost, placesPath+"/"+retired+"/retire", map[string]any{"reason": passReason}); code != http.StatusOK {
		t.Fatalf("retire = %d %v", code, body)
	}
	for name, id := range map[string]string{"inactive": inactive, "retired": retired} {
		code, body := a.issue(passBody(id, nil))
		if code != http.StatusConflict || errCode(body) != "overflow_pass.place_unavailable" {
			t.Errorf("%s place = %d %v, want 409 overflow_pass.place_unavailable", name, code, body)
		}
	}
	code, body := a.issue(passBody("0198a7e0-0000-7000-8000-000000000000", nil))
	if code != http.StatusNotFound || errCode(body) != "overflow_place.not_found" {
		t.Errorf("unknown place = %d %v, want 404 overflow_place.not_found", code, body)
	}
	if n := e.count(`select count(*) from overflow_passes`); n != 0 {
		t.Errorf("passes = %d, want 0", n)
	}
}

func TestVoidPass(t *testing.T) {
	e := newDeviceEnv(t)
	a := newPassAdmin(e)
	placeID := a.place("Parqueo Norte", 3, nil)["id"].(string)
	now := e.clk.Now()
	_, body := a.issue(passBody(placeID, map[string]any{"plate": "c-1"}))
	issued := field(body, "data.pass.id").(string)
	inside := a.seed(placeID, "inside", now.Add(-time.Hour), now.Add(time.Hour))
	exited := a.seed(placeID, "exited", now.Add(-time.Hour), now.Add(time.Hour))
	if i, today := a.counts(placeID); i != 1 || today != 2 {
		t.Fatalf("counts = %d, %d, want 1, 2", i, today)
	}

	voidPath := func(id string) string { return "/v1/admin/overflow-passes/" + id + "/void" }
	code, body := a.do(http.MethodPost, voidPath(issued), map[string]any{"reason": "  " + voidReason + " "})
	if code != http.StatusOK || field(body, "data.status") != "void" || field(body, "data.voided_at") != "2026-11-20T12:00:00Z" || field(body, "data.id") != issued {
		t.Fatalf("void issued = %d %v, want 200 void at now", code, body)
	}
	row := testsupport.AssertAudited(t, e.db.Super, "overflow_pass.voided", issued)
	if row.ActorKind != "admin" || row.Reason != voidReason || row.Before["status"] != "issued" || row.After["status"] != "void" {
		t.Errorf("audit = %+v, want admin, the trimmed reason, issued -> void", row)
	}
	if code, body = a.do(http.MethodPost, voidPath(inside), map[string]any{"reason": voidReason}); code != http.StatusOK || field(body, "data.status") != "void" {
		t.Errorf("void inside = %d %v, want 200", code, body)
	}
	if i, today := a.counts(placeID); i != 0 || today != 0 {
		t.Errorf("counts after the voids = %d, %d, want 0, 0 (void frees the capacity)", i, today)
	}
	for name, id := range map[string]string{"exited": exited, "void": issued} {
		code, body = a.do(http.MethodPost, voidPath(id), map[string]any{"reason": voidReason})
		if code != http.StatusConflict || errCode(body) != "overflow_pass.invalid_state" || field(body, "error.details.status") != map[string]string{"exited": "exited", "void": "void"}[name] {
			t.Errorf("void %s = %d %v, want 409 invalid_state with its status", name, code, body)
		}
	}
	if code, body = a.do(http.MethodPost, voidPath("0198a7e0-0000-7000-8000-000000000000"), map[string]any{"reason": voidReason}); code != http.StatusNotFound || errCode(body) != "overflow_pass.not_found" {
		t.Errorf("void unknown = %d %v, want 404 overflow_pass.not_found", code, body)
	}
	if code, body = a.do(http.MethodPost, voidPath("not-a-uuid"), map[string]any{"reason": voidReason}); code != http.StatusNotFound {
		t.Errorf("void malformed id = %d %v, want 404", code, body)
	}
	if code, body = a.do(http.MethodPost, voidPath(exited), map[string]any{"reason": "no"}); code != http.StatusUnprocessableEntity {
		t.Errorf("void short reason = %d %v, want 422", code, body)
	}
	if n := e.count(`select count(*) from audit_log where action = 'overflow_pass.voided'`); n != 2 {
		t.Errorf("voided audit rows = %d, want 2", n)
	}
}

// Every place answer carries the live counts: the list, and a PATCH. Create
// answers 0 and 0.
func TestPlaces_ListShowsCounts(t *testing.T) {
	e := newDeviceEnv(t)
	a := newPassAdmin(e)
	place := a.place("Parqueo Norte", 10, nil)
	if place["inside"] != float64(0) || place["issued_today"] != float64(0) {
		t.Errorf("created place counts = %v / %v, want 0 / 0", place["inside"], place["issued_today"])
	}
	id := place["id"].(string)
	other := a.place("Parqueo Sur", 10, nil)["id"].(string)
	now := e.clk.Now()
	a.seed(id, "inside", now.Add(-time.Hour), now.Add(time.Hour))
	a.seed(id, "inside", now.Add(-time.Hour), now.Add(time.Hour))
	a.seed(id, "issued", now.Add(-time.Hour), now.Add(time.Hour))
	a.seed(id, "issued", now.Add(-48*time.Hour), now.Add(-24*time.Hour)) // expired
	a.seed(id, "exited", now.Add(-time.Hour), now.Add(time.Hour))
	a.seed(other, "inside", now.Add(-time.Hour), now.Add(time.Hour))

	if inside, today := a.counts(id); inside != 2 || today != 3 {
		t.Errorf("list counts = inside %d issued_today %d, want 2 and 3", inside, today)
	}
	if inside, today := a.counts(other); inside != 1 || today != 1 {
		t.Errorf("other place counts = %d, %d, want 1, 1", inside, today)
	}
	code, body := a.do(http.MethodPatch, placesPath+"/"+id, placeBody("Parqueo Norte", map[string]any{"capacity": 12}))
	if code != http.StatusOK || field(body, "data.inside") != float64(2) || field(body, "data.issued_today") != float64(3) || field(body, "data.capacity") != float64(12) {
		t.Errorf("patch answer = %d %v, want live counts 2 and 3", code, body)
	}
	// A PATCH that changes nothing answers the counts too.
	code, body = a.do(http.MethodPatch, placesPath+"/"+id, placeBody("Parqueo Norte", map[string]any{"capacity": 12}))
	if code != http.StatusOK || field(body, "data.inside") != float64(2) || field(body, "data.issued_today") != float64(3) {
		t.Errorf("no-op patch answer = %d %v, want live counts 2 and 3", code, body)
	}
	code, body = a.do(http.MethodPost, placesPath+"/"+id+"/retire", map[string]any{"reason": passReason})
	if code != http.StatusOK || field(body, "data.inside") != float64(2) || field(body, "data.issued_today") != float64(3) {
		t.Errorf("retire answer = %d %v, want live counts 2 and 3", code, body)
	}
}

func TestPlacePasses_List(t *testing.T) {
	e := newDeviceEnv(t)
	a := newPassAdmin(e)
	placeID := a.place("Parqueo Norte", 10, nil)["id"].(string)
	other := a.place("Parqueo Sur", 10, nil)["id"].(string)
	now := e.clk.Now()
	var want []string // newest first
	for i, st := range []string{"exited", "inside", "issued", "inside", "void"} {
		want = append([]string{a.seed(placeID, st, now.Add(time.Duration(i)*time.Minute), now.Add(time.Hour))}, want...)
	}
	a.seed(other, "inside", now, now.Add(time.Hour))
	path := placesPath + "/" + placeID + "/passes"

	list := func(query string) ([]string, string) {
		t.Helper()
		code, body := a.do(http.MethodGet, path+query, nil)
		if code != http.StatusOK {
			t.Fatalf("GET %s = %d %v", path+query, code, body)
		}
		next, _ := field(body, "meta.page.next_cursor").(string)
		return ids(body), next
	}
	if got, _ := list(""); !reflect.DeepEqual(got, want) {
		t.Errorf("all = %v, want %v newest first", got, want)
	}
	if got, _ := list("?status=inside"); !reflect.DeepEqual(got, []string{want[1], want[3]}) {
		t.Errorf("inside = %v, want %v", got, []string{want[1], want[3]})
	}
	page1, next := list("?limit=2")
	if !reflect.DeepEqual(page1, want[:2]) || next == "" {
		t.Fatalf("page 1 = %v next %q, want %v and a cursor", page1, next, want[:2])
	}
	page2, next2 := list("?limit=2&cursor=" + url.QueryEscape(next))
	page3, last := list("?limit=2&cursor=" + url.QueryEscape(next2))
	if !reflect.DeepEqual(page2, want[2:4]) || !reflect.DeepEqual(page3, want[4:]) || last != "" {
		t.Errorf("pages = %v, %v (cursor %q), want %v then %v", page2, page3, last, want[2:4], want[4:])
	}
	code, body := a.do(http.MethodGet, path+"?status=bogus", nil)
	if code != http.StatusUnprocessableEntity {
		t.Errorf("bad status = %d %v, want 422", code, body)
	}
	if code, body = a.do(http.MethodGet, path+"?cursor=zzz", nil); code != http.StatusUnprocessableEntity {
		t.Errorf("bad cursor = %d %v, want 422", code, body)
	}
	if code, body = a.do(http.MethodGet, placesPath+"/0198a7e0-0000-7000-8000-000000000000/passes", nil); code != http.StatusNotFound || errCode(body) != "overflow_place.not_found" {
		t.Errorf("unknown place = %d %v, want 404", code, body)
	}
	_, body = a.do(http.MethodGet, path+"?limit=1", nil)
	item := body["data"].([]any)[0].(map[string]any)
	if item["place_id"] != placeID || item["issued_by"].(map[string]any)["id"] != a.p.public.String() || item["plate_display"] == nil {
		t.Errorf("pass item = %v, want place_id, issued_by and plate", item)
	}
	if _, has := item["code_hash"]; has {
		t.Errorf("pass item exposes a hash: %v", item)
	}
}

// Capacity 1, the place row held by a test connection: two issues both wait
// for it, and after the release exactly one takes the slot.
func TestIssuePass_RaceForLastSlot(t *testing.T) {
	e := newDeviceEnv(t)
	a := newPassAdmin(e)
	placeID := a.place("Parqueo Norte", 1, nil)["id"].(string)

	hold, err := e.db.App.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = hold.Rollback(t.Context()) }()
	if _, err := hold.Exec(t.Context(), `select 1 from overflow_places where public_id = $1 for update`, placeID); err != nil {
		t.Fatal(err)
	}
	var (
		wg   sync.WaitGroup
		recs [2]*httptest.ResponseRecorder
	)
	for i := range recs {
		req := jsonReq(http.MethodPost, passesPath, passBody(placeID, map[string]any{"plate": fmt.Sprintf("r-%d", i+1)}))
		wg.Go(func() { recs[i] = e.serve(req, a.p.token) })
	}
	waitBlocked(t, e.db, 2) // both reached the place lock before either read the counts
	if err := hold.Commit(t.Context()); err != nil {
		t.Fatal(err)
	}
	wg.Wait()

	created, full := 0, 0
	for _, rec := range recs {
		body := decodeBody(t, rec)
		switch {
		case rec.Code == http.StatusCreated:
			created++
		case rec.Code == http.StatusConflict && errCode(body) == "overflow_pass.place_full" && field(body, "error.details.capacity") == float64(1):
			full++
		default:
			t.Errorf("response = %d %v, want 201 or 409 overflow_pass.place_full", rec.Code, body)
		}
	}
	if created != 1 || full != 1 {
		t.Errorf("created %d, refused %d, want 1 and 1", created, full)
	}
	if n := e.count(`select count(*) from overflow_passes where status = 'issued'`); n != 1 {
		t.Errorf("issued passes = %d, want 1", n)
	}
}
