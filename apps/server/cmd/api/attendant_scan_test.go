package main

import (
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/authz"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/errcodes"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/ratelimit"
	"github.com/XYZLZ/MyPark/apps/server/internal/testsupport"
)

const (
	attendantMePath   = "/v1/attendant/me"
	attendantScanPath = "/v1/attendant/passes/scan"
)

func checkInPath(id string) string  { return "/v1/attendant/passes/" + id + "/check-in" }
func checkOutPath(id string) string { return "/v1/attendant/passes/" + id + "/check-out" }

// deskAttendant is an attendant bound to a fresh overflow place of the env.
type deskAttendant struct {
	admin    passAdmin
	e        *deviceEnv
	placeID  string // public id
	placeRow int64
	user     testsupport.SeededUser
}

func newDeskAttendant(e *deviceEnv, a passAdmin, name string, capacity int) deskAttendant {
	e.t.Helper()
	placeID := a.place(name, capacity, nil)["id"].(string)
	var row int64
	if err := e.db.Super.QueryRow(e.t.Context(), `select id from overflow_places where public_id = $1`, placeID).Scan(&row); err != nil {
		e.t.Fatal(err)
	}
	u := testsupport.SeedAttendantAt(e.t, e.db, row, "", e.clk.Now(), func(sub, sid uuid.UUID) (string, error) {
		tok, _, err := e.signer.Sign(sub, sid, authz.RoleAttendant)
		return tok, err
	})
	return deskAttendant{admin: a, e: e, placeID: placeID, placeRow: row, user: u}
}

// do sends a request as the attendant and returns the status, the decoded body
// and the raw body text.
func (d deskAttendant) do(method, path string, body any) (int, map[string]any, string) {
	d.e.t.Helper()
	rec := d.e.serve(jsonReq(method, path, body), d.user.Token)
	return rec.Code, decodeBody(d.e.t, rec), rec.Body.String()
}

// issue sends a driver to the attendant's place and returns the pass id and code.
func (d deskAttendant) issue() (id, code string) {
	d.e.t.Helper()
	status, body := d.admin.issue(passBody(d.placeID, nil))
	if status != http.StatusCreated {
		d.e.t.Fatalf("issue = %d %v", status, body)
	}
	return field(body, "data.pass.id").(string), field(body, "data.pass_code").(string)
}

func (d deskAttendant) scan(code string) (map[string]any, string) {
	d.e.t.Helper()
	status, body, raw := d.do(http.MethodPost, attendantScanPath, map[string]any{"code": code})
	if status != http.StatusOK {
		d.e.t.Fatalf("scan = %d %s, want 200", status, raw)
	}
	return body["data"].(map[string]any), raw
}

func (d deskAttendant) inside() int {
	d.e.t.Helper()
	status, body, raw := d.do(http.MethodGet, attendantMePath, nil)
	if status != http.StatusOK {
		d.e.t.Fatalf("me = %d %s", status, raw)
	}
	return int(field(body, "data.place.inside").(float64))
}

func (d deskAttendant) wantError(status int, code errcodes.Code, method, path string) map[string]any {
	d.e.t.Helper()
	got, body, raw := d.do(method, path, nil)
	if got != status || errCode(body) != string(code) {
		d.e.t.Fatalf("%s %s = %d %s, want %d %s", method, path, got, raw, status, code)
	}
	return body
}

func TestAttendantMe(t *testing.T) {
	e := newDeviceEnv(t)
	a := newPassAdmin(e)
	d := newDeskAttendant(e, a, "Parqueo Norte", 5)
	now := e.clk.Now()
	a.seed(d.placeID, "inside", now.Add(-time.Hour), now.Add(time.Hour))
	a.seed(d.placeID, "issued", now.Add(-time.Hour), now.Add(time.Hour))
	a.seed(d.placeID, "exited", now.Add(-time.Hour), now.Add(time.Hour))
	other := newDeskAttendant(e, a, "Parqueo Sur", 5)
	a.seed(other.placeID, "inside", now.Add(-time.Hour), now.Add(time.Hour))

	status, body, raw := d.do(http.MethodGet, attendantMePath, nil)
	if status != http.StatusOK {
		t.Fatalf("me = %d %s", status, raw)
	}
	for path, want := range map[string]any{
		"data.user.id": d.user.PublicID.String(), "data.user.first_name": "Seed", "data.user.last_name": "Attendant",
		"data.place.id": d.placeID, "data.place.name": "Parqueo Norte", "data.place.address": "Calle El Conde 55",
		"data.place.capacity": float64(5), "data.place.inside": float64(1), "data.place.issued_today": float64(2),
	} {
		if got := field(body, path); got != want {
			t.Errorf("%s = %v, want %v", path, got, want)
		}
	}
	if u, _ := field(body, "data.place.map_url").(string); !strings.HasPrefix(u, "https://") {
		t.Errorf("map_url = %q, want an https link", u)
	}
	place := field(body, "data.place").(map[string]any)
	if len(place) != 7 || len(field(body, "data.user").(map[string]any)) != 3 {
		t.Errorf("answer carries extra fields: %v", body["data"])
	}
}

type scanRow struct {
	entityID *string
	actor    string
	userID   *int64
	outcome  string
}

func (e *deviceEnv) scanRows() []scanRow {
	e.t.Helper()
	rows, err := e.db.Super.Query(e.t.Context(), `select entity_id, actor_kind, actor_user_id, after->>'outcome'
		from audit_log where action = 'overflow_pass.scanned' order by id`)
	if err != nil {
		e.t.Fatal(err)
	}
	defer rows.Close()
	var out []scanRow
	for rows.Next() {
		var r scanRow
		if err := rows.Scan(&r.entityID, &r.actor, &r.userID, &r.outcome); err != nil {
			e.t.Fatal(err)
		}
		out = append(out, r)
	}
	return out
}

func TestScan_Outcomes(t *testing.T) {
	e := newDeviceEnv(t)
	a := newPassAdmin(e)
	d := newDeskAttendant(e, a, "Parqueo Norte", 9)
	south := newDeskAttendant(e, a, "Parqueo Sur", 9)

	type step struct {
		name, code, outcome string
		next                *string
		passID              string // the audit entity, "" for none
		plate               bool
	}
	str := func(s string) *string { return &s }
	var steps []step
	var secrets []string

	run := func(s step) {
		t.Helper()
		data, raw := d.scan(s.code)

		if data["outcome"] != s.outcome {
			t.Errorf("%s: outcome = %v, want %s (%s)", s.name, data["outcome"], s.outcome, raw)
		}
		if got := field(map[string]any{"data": data}, "data.next_action"); (got == nil) != (s.next == nil) || (s.next != nil && got != *s.next) {
			t.Errorf("%s: next_action = %v, want %v", s.name, got, s.next)
		}
		pass, _ := data["pass"].(map[string]any)
		if s.plate != (pass != nil) {
			t.Errorf("%s: pass = %v, want present: %v", s.name, pass, s.plate)
		}
		if pass != nil && (pass["plate_display"] != "a-123456" || pass["id"] != s.passID) {
			t.Errorf("%s: pass = %v, want plate a-123456 and id %s", s.name, pass, s.passID)
		}
		for _, c := range secrets {
			if strings.Contains(raw, c) || strings.Contains(raw, groupedCode(c)) {
				t.Errorf("%s: the answer echoes a pass code: %s", s.name, raw)
			}
		}
		steps = append(steps, s)
	}

	// Own issued pass: typed grouped, then as the QR text.
	id, code := d.issue()
	secrets = append(secrets, code)
	run(step{"issued, grouped", groupedCode(code), "ok", str("check_in"), id, true})
	run(step{"issued, QR text", "MPPASS:" + code, "ok", str("check_in"), id, true})
	// Inside.
	if status, body, raw := d.do(http.MethodPost, checkInPath(id), nil); status != http.StatusOK {
		t.Fatalf("check-in = %d %v %s", status, body, raw)
	}
	run(step{"inside", code, "ok", str("check_out"), id, true})
	// Exited.
	if status, _, raw := d.do(http.MethodPost, checkOutPath(id), nil); status != http.StatusOK {
		t.Fatalf("check-out = %d %s", status, raw)
	}
	run(step{"exited", code, "exited", nil, id, true})
	// Void.
	voidID, voidCode := d.issue()
	secrets = append(secrets, voidCode)
	if status, body := a.do(http.MethodPost, "/v1/admin/overflow-passes/"+voidID+"/void", map[string]any{"reason": voidReason}); status != http.StatusOK {
		t.Fatalf("void = %d %v", status, body)
	}
	run(step{"void", voidCode, "void", nil, voidID, true})
	// Expired: issued yesterday (the lot day ended).
	expID, expCode := d.issue()
	secrets = append(secrets, expCode)
	if _, err := e.db.Super.Exec(t.Context(), `update overflow_passes set expires_at = $2 where public_id = $1`, expID, e.clk.Now().Add(-time.Minute)); err != nil {
		t.Fatal(err)
	}
	run(step{"expired", expCode, "expired", nil, expID, true})
	// Another place: the pass is not revealed.
	_, southCode := south.issue()
	secrets = append(secrets, southCode)
	run(step{"other place", southCode, "wrong_place", nil, "", false})
	// Unknown: garbage, a reservation QR, a well-formed code that matches nothing.
	run(step{"garbage", "hello world", "unknown", nil, "", false})
	run(step{"reservation QR", strings.Repeat("Ab3_", 21) + "Zz", "unknown", nil, "", false})
	run(step{"no such pass", "MPPASS:0000-0000-0000-0000", "unknown", nil, "", false})

	rows := e.scanRows()
	if len(rows) != len(steps) {
		t.Fatalf("scan audit rows = %d, want one per scan (%d)", len(rows), len(steps))
	}
	for i, s := range steps {
		r := rows[i]
		if r.outcome != s.outcome || r.actor != "user" || r.userID == nil || *r.userID != d.user.ID {
			t.Errorf("%s: audit = %+v, want outcome %s by user %d", s.name, r, s.outcome, d.user.ID)
		}
		if (s.passID == "") != (r.entityID == nil) || (r.entityID != nil && *r.entityID != s.passID) {
			t.Errorf("%s: audit entity = %v, want %q", s.name, r.entityID, s.passID)
		}
	}

	// No code and no hash anywhere in the audit log.
	for _, c := range []string{code, voidCode, expCode, southCode} {
		sum := sha256.Sum256([]byte(c))
		if n := e.count(`select count(*) from audit_log where to_jsonb(audit_log)::text ~* $1`, c+"|"+hex.EncodeToString(sum[:])); n != 0 {
			t.Errorf("audit rows holding a pass code or hash = %d, want 0", n)
		}
	}
}

func TestCheckInOut(t *testing.T) {
	e := newDeviceEnv(t)
	a := newPassAdmin(e)
	d := newDeskAttendant(e, a, "Parqueo Norte", 5)
	south := newDeskAttendant(e, a, "Parqueo Sur", 5)
	id, code := d.issue()
	southID, _ := south.issue()

	status, body, raw := d.do(http.MethodPost, checkInPath(id), nil)
	if status != http.StatusOK {
		t.Fatalf("check-in = %d %s", status, raw)
	}
	for path, want := range map[string]any{
		"data.id": id, "data.status": "inside", "data.plate_display": "a-123456", "data.checked_out_at": nil,
	} {
		if got := field(body, path); got != want {
			t.Errorf("check-in %s = %v, want %v", path, got, want)
		}
	}
	if field(body, "data.checked_in_at") == nil || len(body["data"].(map[string]any)) != 7 {
		t.Errorf("check-in answer = %v, want checked_in_at set and the 7 AttendantPass fields", body["data"])
	}
	var by int64
	if err := e.db.Super.QueryRow(t.Context(), `select checked_in_by from overflow_passes where public_id = $1`, id).Scan(&by); err != nil || by != d.user.ID {
		t.Errorf("checked_in_by = %d (%v), want the attendant %d", by, err, d.user.ID)
	}
	if got := d.inside(); got != 1 {
		t.Errorf("inside after check-in = %d, want 1", got)
	}
	row := testsupport.AssertAudited(t, e.db.Super, "overflow_pass.checked_in", id)
	if row.ActorKind != "user" || row.ActorUserID == nil || *row.ActorUserID != d.user.ID ||
		row.Before["status"] != "issued" || row.After["status"] != "inside" {
		t.Errorf("check-in audit = %+v, want user actor, issued -> inside", row)
	}

	// Twice: invalid state with the current status.
	if got := d.wantError(http.StatusConflict, errcodes.OverflowPassInvalidState, http.MethodPost, checkInPath(id)); field(got, "error.details.status") != "inside" {
		t.Errorf("second check-in details = %v, want status inside", got)
	}
	// The other place's pass looks like a missing one.
	d.wantError(http.StatusNotFound, errcodes.OverflowPassNotFound, http.MethodPost, checkInPath(southID))
	d.wantError(http.StatusNotFound, errcodes.OverflowPassNotFound, http.MethodPost, checkOutPath(southID))
	d.wantError(http.StatusNotFound, errcodes.OverflowPassNotFound, http.MethodPost, checkInPath(uuid.NewString()))
	d.wantError(http.StatusNotFound, errcodes.OverflowPassNotFound, http.MethodPost, checkOutPath("not-a-uuid"))
	if n := e.count(`select count(*) from overflow_passes where status = 'issued' and public_id = $1`, southID); n != 1 {
		t.Errorf("the other place's pass changed")
	}
	// An issued pass cannot be checked out.
	otherID, _ := d.issue()
	if got := d.wantError(http.StatusConflict, errcodes.OverflowPassInvalidState, http.MethodPost, checkOutPath(otherID)); field(got, "error.details.status") != "issued" {
		t.Errorf("check-out of an issued pass details = %v, want status issued", got)
	}

	status, body, raw = d.do(http.MethodPost, checkOutPath(id), nil)
	if status != http.StatusOK || field(body, "data.status") != "exited" || field(body, "data.checked_out_at") == nil {
		t.Fatalf("check-out = %d %s, want 200 exited", status, raw)
	}
	if got := d.inside(); got != 0 {
		t.Errorf("inside after check-out = %d, want 0", got)
	}
	row = testsupport.AssertAudited(t, e.db.Super, "overflow_pass.checked_out", id)
	if row.ActorKind != "user" || row.ActorUserID == nil || *row.ActorUserID != d.user.ID ||
		row.Before["status"] != "inside" || row.After["status"] != "exited" {
		t.Errorf("check-out audit = %+v, want user actor, inside -> exited", row)
	}
	if got := d.wantError(http.StatusConflict, errcodes.OverflowPassInvalidState, http.MethodPost, checkOutPath(id)); field(got, "error.details.status") != "exited" {
		t.Errorf("second check-out details = %v, want status exited", got)
	}
	// Nothing in the audit rows carries the code.
	if n := e.count(`select count(*) from audit_log where to_jsonb(audit_log)::text ~* $1`, code); n != 0 {
		t.Errorf("audit rows holding the code = %d, want 0", n)
	}
}

// Review Focus 4: a car checked in before midnight leaves after it.
func TestCheckOut_AfterMidnight(t *testing.T) {
	e := newDeviceEnv(t)
	a := newPassAdmin(e)
	d := newDeskAttendant(e, a, "Parqueo Norte", 5)
	now := e.clk.Now() // 08:00 lot time; the pass expired at 00:00, 20 minutes after the check-in at 23:50
	id := a.seed(d.placeID, "inside", now.Add(-8*time.Hour-10*time.Minute), now.Add(-8*time.Hour))
	if got := d.inside(); got != 1 {
		t.Fatalf("inside before = %d, want 1", got)
	}
	status, body, raw := d.do(http.MethodPost, checkOutPath(id), nil)
	if status != http.StatusOK || field(body, "data.status") != "exited" {
		t.Fatalf("check-out after midnight = %d %s, want 200 exited", status, raw)
	}
	if got := d.inside(); got != 0 {
		t.Errorf("inside after = %d, want 0", got)
	}
	// An inside pass past its day still scans as check_out; after the check-out it scans as exited.
	const lateCode = "ABCDEFGHJKMNPQRS"
	insideID := a.seed(d.placeID, "inside", now.Add(-9*time.Hour), now.Add(-8*time.Hour))
	if _, err := e.db.Super.Exec(t.Context(), `update overflow_passes set code_hash = sha256($2::bytea) where public_id = $1`, insideID, []byte(lateCode)); err != nil {
		t.Fatal(err)
	}
	if data, raw := d.scan(lateCode); data["outcome"] != "ok" || data["next_action"] != "check_out" {
		t.Errorf("scan of an inside pass past its day = %s, want ok with next_action check_out", raw)
	}
	if status, _, raw := d.do(http.MethodPost, checkOutPath(insideID), nil); status != http.StatusOK {
		t.Errorf("second late check-out = %d %s", status, raw)
	}
	if data, raw := d.scan(lateCode); data["outcome"] != "exited" || data["next_action"] != nil {
		t.Errorf("scan after check-out = %s, want exited with no next action", raw)
	}
}

func TestCheckIn_ExpiredPass(t *testing.T) {
	e := newDeviceEnv(t)
	a := newPassAdmin(e)
	d := newDeskAttendant(e, a, "Parqueo Norte", 5)
	now := e.clk.Now()
	id := a.seed(d.placeID, "issued", now.Add(-20*time.Hour), now.Add(-time.Minute))
	d.wantError(http.StatusConflict, errcodes.OverflowPassExpired, http.MethodPost, checkInPath(id))
	if n := e.count(`select count(*) from overflow_passes where public_id = $1 and status = 'issued'`, id); n != 1 {
		t.Error("an expired pass was checked in")
	}
	if n := e.count(`select count(*) from audit_log where action = 'overflow_pass.checked_in'`); n != 0 {
		t.Errorf("audit rows for a refused check-in = %d, want 0", n)
	}
	// A void pass is refused by status, not by the clock.
	voidID := a.seed(d.placeID, "void", now.Add(-20*time.Hour), now.Add(-time.Minute))
	if got := d.wantError(http.StatusConflict, errcodes.OverflowPassInvalidState, http.MethodPost, checkInPath(voidID)); field(got, "error.details.status") != "void" {
		t.Errorf("void details = %v", got)
	}
}

func TestAttendant_PlaceRetiredLosesAccess(t *testing.T) {
	e := newDeviceEnv(t)
	a := newPassAdmin(e)
	retired := newDeskAttendant(e, a, "Parqueo Norte", 5)
	inactive := newDeskAttendant(e, a, "Parqueo Sur", 5)
	retiredPass, _ := retired.issue()
	insidePass := a.seed(retired.placeID, "inside", e.clk.Now().Add(-time.Hour), e.clk.Now().Add(time.Hour))

	if status, body := a.do(http.MethodPost, placesPath+"/"+retired.placeID+"/retire", map[string]any{"reason": passReason}); status != http.StatusOK {
		t.Fatalf("retire = %d %v", status, body)
	}
	if status, body := a.do(http.MethodPatch, placesPath+"/"+inactive.placeID, placeBody("Parqueo Sur", map[string]any{"capacity": 5, "active": false})); status != http.StatusOK {
		t.Fatalf("deactivate = %d %v", status, body)
	}
	for _, d := range []deskAttendant{retired, inactive} {
		d.wantError(http.StatusForbidden, errcodes.AttendantPlaceUnavailable, http.MethodGet, attendantMePath)
		if status, body, raw := d.do(http.MethodPost, attendantScanPath, map[string]any{"code": "MPPASS:0000-0000-0000-0000"}); status != http.StatusForbidden || errCode(body) != string(errcodes.AttendantPlaceUnavailable) {
			t.Errorf("scan = %d %s, want 403 attendant.place_unavailable", status, raw)
		}
		d.wantError(http.StatusForbidden, errcodes.AttendantPlaceUnavailable, http.MethodPost, checkInPath(retiredPass))
		d.wantError(http.StatusForbidden, errcodes.AttendantPlaceUnavailable, http.MethodPost, checkOutPath(insidePass))
	}
	// A refused request audits no scan.
	if rows := e.scanRows(); len(rows) != 0 {
		t.Errorf("scan audit rows = %d, want 0", len(rows))
	}
	// Known limit: the pass inside the retired place stays inside until an admin voids it.
	if status, body := a.do(http.MethodPost, "/v1/admin/overflow-passes/"+insidePass+"/void", map[string]any{"reason": voidReason}); status != http.StatusOK {
		t.Errorf("admin void of an inside pass = %d %v, want 200", status, body)
	}
}

func TestScan_RateLimited(t *testing.T) {
	e := newDeviceEnv(t, func(d *deps) { d.limiter = ratelimit.NewMemory(d.clock) })
	a := newPassAdmin(e)
	d := newDeskAttendant(e, a, "Parqueo Norte", 5)
	other := newDeskAttendant(e, a, "Parqueo Sur", 5)
	for i := range 30 {
		if status, _, raw := d.do(http.MethodPost, attendantScanPath, map[string]any{"code": "nothing"}); status != http.StatusOK {
			t.Fatalf("scan %d = %d %s, want 200", i+1, status, raw)
		}
	}
	rec := e.serve(jsonReq(http.MethodPost, attendantScanPath, map[string]any{"code": "nothing"}), d.user.Token)
	if rec.Code != http.StatusTooManyRequests || errCode(decodeBody(t, rec)) != string(errcodes.RateLimitExceeded) || rec.Header().Get("Retry-After") == "" {
		t.Fatalf("31st scan = %d %s, want 429 with Retry-After", rec.Code, rec.Body)
	}
	if status, _, raw := other.do(http.MethodPost, attendantScanPath, map[string]any{"code": "nothing"}); status != http.StatusOK {
		t.Errorf("another attendant's scan = %d %s, want 200 (per-user bucket)", status, raw)
	}
}

// Review Focus 4 and D13: two attendants scan the same pass at once. The test
// connection holds the pass row, both check-ins reach it and wait, and after
// the release exactly one wins; the other re-reads the status under the lock.
func TestCheckIn_DoubleScanRace(t *testing.T) {
	e := newDeviceEnv(t)
	a := newPassAdmin(e)
	d := newDeskAttendant(e, a, "Parqueo Norte", 5)
	id, _ := d.issue()

	hold, err := e.db.App.Begin(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = hold.Rollback(t.Context()) }()
	if _, err := hold.Exec(t.Context(), `select 1 from overflow_passes where public_id = $1 for update`, id); err != nil {
		t.Fatal(err)
	}
	var (
		wg   sync.WaitGroup
		recs [2]*httptest.ResponseRecorder
	)
	for i := range recs {
		wg.Go(func() { recs[i] = e.serve(jsonReq(http.MethodPost, checkInPath(id), nil), d.user.Token) })
	}
	waitBlocked(t, e.db, 2) // both reached the pass row and wait for it
	if err := hold.Commit(t.Context()); err != nil {
		t.Fatal(err)
	}
	wg.Wait()

	var ok, conflict int
	for _, rec := range recs {
		body := decodeBody(t, rec)
		switch {
		case rec.Code == http.StatusOK:
			ok++
		case rec.Code == http.StatusConflict && errCode(body) == string(errcodes.OverflowPassInvalidState) && field(body, "error.details.status") == "inside":
			conflict++
		default:
			t.Errorf("check-in = %d %s, want 200 or 409 invalid_state {status: inside}", rec.Code, rec.Body)
		}
	}
	if ok != 1 || conflict != 1 {
		t.Fatalf("outcomes: %d ok, %d conflict, want one of each", ok, conflict)
	}
	if got := d.inside(); got != 1 {
		t.Errorf("inside = %d, want 1 (counted once)", got)
	}
	if n := e.count(`select count(*) from audit_log where action = 'overflow_pass.checked_in' and entity_id = $1`, id); n != 1 {
		t.Errorf("checked_in audit rows = %d, want 1", n)
	}
}
