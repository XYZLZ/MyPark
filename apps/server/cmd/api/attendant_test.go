package main

import (
	"fmt"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"

	gojwt "github.com/golang-jwt/jwt/v5"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/authz"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/errcodes"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/jwt"
)

const (
	attendantPW  = "Invitee-pass-2026"
	acceptPath   = "/v1/auth/invitations/accept"
	attendReason = "New shift at the north lot"
)

func attendantsPath(placeID string) string { return placesPath + "/" + placeID + "/attendants" }

func (e *adminLotEnv) newPlace(name string) string {
	e.t.Helper()
	return e.layoutOK("POST", placesPath, placeBody(name, nil), http.StatusCreated)["id"].(string)
}

func inviteBody(email string) map[string]any {
	return map[string]any{"email": email, "first_name": "Nora", "last_name": "Gómez", "locale": "en", "reason": attendReason}
}

// inviteCode is the plaintext attendant_invite code queued for email.
func (e *adminLotEnv) inviteCode(email string) string {
	e.t.Helper()
	var code string
	err := e.db.Super.QueryRow(e.t.Context(), `select payload->>'code' from outbox_messages
		where template = 'attendant_invite' and to_address = $1 order by id desc limit 1`, email).Scan(&code)
	if err != nil {
		e.t.Fatalf("invite code of %s: %v", email, err)
	}
	return code
}

func (e *adminLotEnv) accept(email, code string) *http.Response {
	e.t.Helper()
	rec := e.serve(jsonReq("POST", acceptPath, map[string]any{"email": email, "code": code, "password": attendantPW}), "")
	return rec.Result()
}

func (e *adminLotEnv) count(q string, args ...any) int {
	e.t.Helper()
	var n int
	if err := e.db.Super.QueryRow(e.t.Context(), q, args...).Scan(&n); err != nil {
		e.t.Fatal(err)
	}
	return n
}

func TestInviteAttendant_CreatesPendingBoundToPlace(t *testing.T) {
	e := newAdminLotEnv(t)
	place := e.newPlace("Parqueo Norte")
	d := e.layoutOK("POST", attendantsPath(place), inviteBody(" Nora@Example.COM "), http.StatusCreated)
	if d["status"] != "pending_verification" || d["email"] != "nora@example.com" || d["first_name"] != "Nora" || d["id"] == "" {
		t.Fatalf("data = %v", d)
	}
	for _, k := range []string{"role", "password_hash", "attendant_place_id", "place_id"} {
		if _, has := d[k]; has {
			t.Errorf("Attendant leaks %q: %v", k, d)
		}
	}
	if got := e.count(`select count(*) from users u join overflow_places p on p.id = u.attendant_place_id
		where u.email = 'nora@example.com' and u.role = 'attendant' and u.status = 'pending_verification'
		  and u.password_hash is null and p.public_id = $1::uuid`, place); got != 1 {
		t.Fatalf("user bound to the place: %d rows", got)
	}
	var name, locale string
	if err := e.db.Super.QueryRow(t.Context(), `select payload->>'place_name', locale from outbox_messages
		where template = 'attendant_invite' and to_address = 'nora@example.com'`).Scan(&name, &locale); err != nil {
		t.Fatalf("outbox: %v", err)
	}
	if name != "Parqueo Norte" || locale != "en" {
		t.Errorf("outbox place_name=%q locale=%q", name, locale)
	}
	rows := e.layoutAudits("attendant.invited")
	if len(rows) != 1 || rows[0].EntityType != "user" || rows[0].EntityID != d["id"] || rows[0].Reason != attendReason || rows[0].After["place_id"] != place {
		t.Fatalf("audit = %+v", rows)
	}
	if n := e.count(`select count(*) from audit_log where action like 'attendant.%' or action like 'admin.%'`); n != 1 {
		t.Errorf("%d audit rows, want exactly the one invite row", n)
	}
	if kind := e.count(`select count(*) from audit_log where action = 'attendant.invited' and actor_kind = 'admin' and actor_user_id = $1`, e.admin.userID); kind != 1 {
		t.Error("audit actor is not the admin")
	}
	// No code, email or name in the audit row.
	var meta string
	_ = e.db.Super.QueryRow(t.Context(), `select coalesce(after::text,'')||coalesce(before::text,'') from audit_log where action = 'attendant.invited'`).Scan(&meta)
	if strings.Contains(meta, "@") || strings.Contains(meta, e.inviteCode("nora@example.com")) {
		t.Errorf("audit holds PII or the code: %s", meta)
	}
	// The stored code is a hash, never the plaintext.
	if n := e.count(`select count(*) from auth_codes where encode(code_hash, 'escape') = $1`, e.inviteCode("nora@example.com")); n != 0 {
		t.Error("the plaintext code is stored")
	}
}

func TestInviteAttendant_ReissueAndConflicts(t *testing.T) {
	e := newAdminLotEnv(t)
	north, south := e.newPlace("Parqueo Norte"), e.newPlace("Parqueo Sur")
	first := e.layoutOK("POST", attendantsPath(north), inviteBody("nora@example.com"), http.StatusCreated)
	old := e.inviteCode("nora@example.com")

	e.clk.Advance(time.Minute)
	again := e.layoutOK("POST", attendantsPath(north), inviteBody("NORA@example.com"), http.StatusOK)
	if again["id"] != first["id"] {
		t.Fatalf("id changed: %v vs %v", again["id"], first["id"])
	}
	fresh := e.inviteCode("nora@example.com")
	if fresh == old {
		t.Fatal("reissue did not renew the code")
	}
	if n := e.count(`select count(*) from auth_codes c join users u on u.id = c.user_id
		where u.email = 'nora@example.com' and c.purpose = 'admin_invite' and c.consumed_at is null`); n != 1 {
		t.Errorf("%d live codes, want 1", n)
	}
	if rows := e.layoutAudits("attendant.invitation_reissued"); len(rows) != 1 || rows[0].Reason != attendReason || rows[0].After["place_id"] != north {
		t.Errorf("reissue audit = %+v", rows)
	}
	if resp := e.accept("nora@example.com", old); resp.StatusCode != http.StatusUnprocessableEntity {
		t.Errorf("old code accepted: %d", resp.StatusCode)
	}

	// Another place, an active driver, a pending driver, an admin: all 409.
	e.layoutRefused("POST", attendantsPath(south), inviteBody("nora@example.com"), http.StatusConflict, errcodes.UserEmailTaken)
	drv := e.mint(userSpec{role: authz.RoleDriver, status: "active", legalOK: true})
	e.layoutRefused("POST", attendantsPath(north), inviteBody(drv.email), http.StatusConflict, errcodes.UserEmailTaken)
	e.layoutRefused("POST", attendantsPath(north), inviteBody(e.admin.email), http.StatusConflict, errcodes.UserEmailTaken)
	// F12: a pending driver registration is refused too, with no takeover.
	if _, err := e.db.Super.Exec(t.Context(), `insert into users (email, password_hash, first_name, last_name, role, status, locale)
		values ('pend@example.com', 'x', 'Pen', 'Ding', 'driver', 'pending_verification', 'en')`); err != nil {
		t.Fatal(err)
	}
	e.layoutRefused("POST", attendantsPath(north), inviteBody("pend@example.com"), http.StatusConflict, errcodes.UserEmailTaken)
	if got := e.count(`select count(*) from users where email = 'pend@example.com' and role = 'driver' and password_hash = 'x'`); got != 1 {
		t.Error("the pending driver row was taken over")
	}
	// A suspended attendant cannot be re-invited either.
	e.layoutOK("POST", "/v1/admin/attendants/"+first["id"].(string)+"/revoke", map[string]any{"reason": attendReason}, http.StatusOK)
	e.layoutRefused("POST", attendantsPath(north), inviteBody("nora@example.com"), http.StatusConflict, errcodes.UserEmailTaken)

	// Refusals write no invite row and no email beyond the two sent.
	if n := e.count(`select count(*) from outbox_messages where template = 'attendant_invite'`); n != 2 {
		t.Errorf("%d attendant_invite emails, want 2", n)
	}
	if n := e.count(`select count(*) from audit_log where action in ('attendant.invited','attendant.invitation_reissued')`); n != 2 {
		t.Errorf("%d invite audit rows, want 2", n)
	}
}

func TestInviteAttendant_ValidationAndRoles(t *testing.T) {
	e := newAdminLotEnv(t)
	place := e.newPlace("Parqueo Norte")
	bad := inviteBody("a@example.com")
	bad["reason"] = "ab"
	e.layoutRefused("POST", attendantsPath(place), bad, http.StatusUnprocessableEntity, errcodes.AdminReasonRequired)
	for _, mut := range []func(map[string]any){
		func(b map[string]any) { b["email"] = "not-an-email" },
		func(b map[string]any) { b["first_name"] = "" },
		func(b map[string]any) { b["locale"] = "fr" },
	} {
		b := inviteBody("a@example.com")
		mut(b)
		e.layoutRefused("POST", attendantsPath(place), b, http.StatusUnprocessableEntity, errcodes.ValidationFailed)
	}
	e.layoutRefused("POST", attendantsPath("00000000-0000-0000-0000-000000000000"), inviteBody("a@example.com"), http.StatusNotFound, errcodes.OverflowPlaceNotFound)
	e.layoutRefused("POST", attendantsPath("nope"), inviteBody("a@example.com"), http.StatusNotFound, errcodes.OverflowPlaceNotFound)
	if rec := e.serve(jsonReq("POST", attendantsPath(place), inviteBody("a@example.com")), e.driver.token); rec.Code != http.StatusForbidden {
		t.Errorf("driver invite = %d, want 403", rec.Code)
	}
	if n := e.count(`select count(*) from users where role = 'attendant'`); n != 0 {
		t.Errorf("%d attendants written by refused invites", n)
	}
}

func TestInviteAttendant_RetiredOrInactivePlace(t *testing.T) {
	e := newAdminLotEnv(t)
	retired := e.newPlace("Parqueo Viejo")
	e.layoutOK("POST", placesPath+"/"+retired+"/retire", map[string]any{"reason": "Closed for good"}, http.StatusOK)
	e.layoutRefused("POST", attendantsPath(retired), inviteBody("a@example.com"), http.StatusConflict, errcodes.OverflowPassPlaceUnavailable)

	inactive := e.layoutOK("POST", placesPath, placeBody("Parqueo Pausa", map[string]any{"active": false}), http.StatusCreated)["id"].(string)
	e.layoutRefused("POST", attendantsPath(inactive), inviteBody("a@example.com"), http.StatusConflict, errcodes.OverflowPassPlaceUnavailable)
	if n := e.count(`select count(*) from users where email = 'a@example.com'`) + e.count(`select count(*) from outbox_messages where template = 'attendant_invite'`) +
		e.count(`select count(*) from audit_log where action like 'attendant.%'`); n != 0 {
		t.Errorf("a refused invite left %d rows", n)
	}
}

// racedInvite holds an uncommitted users row for race@example.com bound to
// holderPlace, starts an invite of the same address to invitePlace, waits until
// that invite's insert is blocked on the held transaction (so its LockUserByEmail
// already saw no row), then commits the held row. It returns the invite status.
func (e *adminLotEnv) racedInvite(holderPlace, invitePlace string) int {
	e.t.Helper()
	ctx := e.t.Context()
	tx, err := e.db.Super.Begin(ctx)
	if err != nil {
		e.t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	// No FK trigger: the held row must not take a key-share lock on its place,
	// or the invite would wait on the place lock instead of on the insert.
	if _, err := tx.Exec(ctx, `set local session_replication_role = replica`); err != nil {
		e.t.Fatal(err)
	}
	if _, err := tx.Exec(ctx, `insert into users (email, first_name, last_name, locale, role, status, attendant_place_id)
		select 'race@example.com', 'Held', 'Row', 'en', 'attendant', 'pending_verification', id
		from overflow_places where public_id = $1::uuid`, holderPlace); err != nil {
		e.t.Fatal(err)
	}
	done := make(chan int, 1)
	go func() {
		done <- e.serve(jsonReq("POST", attendantsPath(invitePlace), inviteBody("race@example.com")), e.admin.token).Code
	}()
	deadline := time.Now().Add(20 * time.Second)
	for {
		var waiting int
		if err := e.db.Super.QueryRow(ctx, `select count(*) from pg_stat_activity
			where wait_event_type = 'Lock' and query ilike '%insert into users%' and pid <> pg_backend_pid()`).Scan(&waiting); err != nil {
			e.t.Fatal(err)
		}
		if waiting > 0 {
			break
		}
		if time.Now().After(deadline) {
			e.t.Fatal("the invite never blocked on the held insert")
		}
		time.Sleep(10 * time.Millisecond)
	}
	if err := tx.Commit(ctx); err != nil {
		e.t.Fatal(err)
	}
	select {
	case code := <-done:
		return code
	case <-time.After(20 * time.Second):
		e.t.Fatal("the invite did not finish")
		return 0
	}
}

// F5: the loser's insert fails with 23505 once; the retry runs in a fresh
// transaction and sees the winner's row, so another place answers 409 and never 500.
func TestInviteAttendant_RaceOtherPlaceRetries(t *testing.T) {
	e := newAdminLotEnv(t)
	a, b := e.newPlace("Parqueo Norte"), e.newPlace("Parqueo Sur")
	if got := e.racedInvite(b, a); got != http.StatusConflict {
		t.Fatalf("status = %d, want 409 user.email_taken", got)
	}
	if n := e.count(`select count(*) from outbox_messages where template = 'attendant_invite'`); n != 0 {
		t.Errorf("%d invite emails for a refused invite", n)
	}
}

// The same place: the retry sees the pending attendant of this place and
// re-issues the invitation (200).
func TestInviteAttendant_RaceSamePlaceReissues(t *testing.T) {
	e := newAdminLotEnv(t)
	a := e.newPlace("Parqueo Norte")
	if got := e.racedInvite(a, a); got != http.StatusOK {
		t.Fatalf("status = %d, want 200 (reissue)", got)
	}
	if n := e.count(`select count(*) from outbox_messages where template = 'attendant_invite'`); n != 1 {
		t.Errorf("%d invite emails, want 1", n)
	}
	if rows := e.layoutAudits("attendant.invitation_reissued"); len(rows) != 1 {
		t.Errorf("reissue audits = %d", len(rows))
	}
}

func TestAcceptInvitation_Attendant(t *testing.T) {
	e := newAdminLotEnv(t)
	place := e.newPlace("Parqueo Norte")
	e.layoutOK("POST", attendantsPath(place), inviteBody("nora@example.com"), http.StatusCreated)
	code := e.inviteCode("nora@example.com")

	if resp := e.accept(" Nora@Example.com ", code); resp.StatusCode != http.StatusNoContent {
		t.Fatalf("accept = %d, want 204", resp.StatusCode)
	}
	if got := e.count(`select count(*) from users where email = 'nora@example.com' and status = 'active' and role = 'attendant'
		and email_verified_at is not null and password_hash is not null and attendant_place_id is not null`); got != 1 {
		t.Fatal("the invitee is not an active attendant bound to the place")
	}
	rows := e.layoutAudits("attendant.invitation_accepted")
	if len(rows) != 1 || rows[0].EntityType != "user" {
		t.Fatalf("accept audit = %+v", rows)
	}
	if n := e.count(`select count(*) from audit_log where action = 'admin.invitation_accepted'`); n != 0 {
		t.Error("an attendant accept wrote an admin audit row")
	}
	if resp := e.accept("nora@example.com", code); resp.StatusCode != http.StatusUnprocessableEntity {
		t.Errorf("reuse = %d, want 422", resp.StatusCode)
	}

	lr := e.serve(jsonReq("POST", "/v1/auth/login", map[string]any{"email": "nora@example.com", "password": attendantPW, "client_kind": "web"}), "")
	if lr.Code != http.StatusOK {
		t.Fatalf("login = %d %s", lr.Code, lr.Body)
	}
	data, _ := decodeBody(t, lr)["data"].(map[string]any)
	tok, _ := data["access_token"].(string)
	var claims gojwt.MapClaims
	if _, _, err := gojwt.NewParser().ParseUnverified(tok, &claims); err != nil {
		t.Fatal(err)
	}
	if aud, _ := claims.GetAudience(); len(aud) != 1 || aud[0] != jwt.AttendantAudience || claims["role"] != "attendant" {
		t.Errorf("claims = %v, want aud %s", claims, jwt.AttendantAudience)
	}

	// An admin invitation still activates an admin and writes its own audit row.
	if rec := e.serve(jsonReq("POST", "/v1/admin/admins", map[string]any{"email": "ada@example.com", "first_name": "Ada", "last_name": "L"}), e.admin.token); rec.Code != http.StatusCreated {
		t.Fatalf("invite admin = %d %s", rec.Code, rec.Body)
	}
	var adminCode string
	if err := e.db.Super.QueryRow(t.Context(), `select payload->>'code' from outbox_messages where template = 'admin_invite' and to_address = 'ada@example.com'`).Scan(&adminCode); err != nil {
		t.Fatal(err)
	}
	if resp := e.accept("ada@example.com", adminCode); resp.StatusCode != http.StatusNoContent {
		t.Fatalf("admin accept = %d", resp.StatusCode)
	}
	if n := e.count(`select count(*) from audit_log where action = 'admin.invitation_accepted'`); n != 1 {
		t.Errorf("%d admin accept audits, want 1", n)
	}
	if n := e.count(`select count(*) from users where email = 'ada@example.com' and role = 'admin' and status = 'active' and attendant_place_id is null`); n != 1 {
		t.Error("admin row wrong")
	}
}

func TestRevokeAttendant(t *testing.T) {
	e := newAdminLotEnv(t)
	f := e.newFixture() // an active attendant with a live session
	att := f.attendant
	revoke := "/v1/admin/attendants/" + att.public.String() + "/revoke"

	e.layoutRefused("POST", revoke, map[string]any{"reason": "ab"}, http.StatusUnprocessableEntity, errcodes.AdminReasonRequired)
	d := e.layoutOK("POST", revoke, map[string]any{"reason": "Left the company"}, http.StatusOK)
	if d["status"] != "suspended" || d["id"] != att.public.String() {
		t.Fatalf("revoked = %v", d)
	}
	rows := e.layoutAudits("attendant.revoked")
	if len(rows) != 1 || rows[0].Reason != "Left the company" || rows[0].EntityType != "user" || rows[0].EntityID != att.public.String() {
		t.Fatalf("audit = %+v", rows)
	}
	rec := e.serve(jsonReq("POST", "/v1/auth/logout", nil), att.token)
	if rec.Code != http.StatusForbidden || errCode(decodeBody(t, rec)) != string(errcodes.AuthAccountSuspended) {
		t.Errorf("revoked attendant logout = %d %s, want 403 auth.account_suspended", rec.Code, rec.Body)
	}
	// Repeating is a 200 with no second audit row.
	e.layoutOK("POST", revoke, map[string]any{"reason": "Left the company"}, http.StatusOK)
	if n := len(e.layoutAudits("attendant.revoked")); n != 1 {
		t.Errorf("%d revoke audit rows, want 1", n)
	}
	// A pending invitee can be revoked too, and can no longer accept.
	place := e.newPlace("Parqueo Norte")
	inv := e.layoutOK("POST", attendantsPath(place), inviteBody("late@example.com"), http.StatusCreated)
	code := e.inviteCode("late@example.com")
	if got := e.layoutOK("POST", "/v1/admin/attendants/"+inv["id"].(string)+"/revoke", map[string]any{"reason": attendReason}, http.StatusOK); got["status"] != "suspended" {
		t.Fatalf("pending revoke = %v", got)
	}
	if resp := e.accept("late@example.com", code); resp.StatusCode != http.StatusUnprocessableEntity {
		t.Errorf("revoked invitee accepted: %d", resp.StatusCode)
	}

	// A driver, an admin and an unknown id are all attendant.not_found.
	for _, id := range []string{e.driver.public.String(), e.admin.public.String(), "00000000-0000-0000-0000-000000000000", "nope"} {
		e.layoutRefused("POST", "/v1/admin/attendants/"+id+"/revoke", map[string]any{"reason": attendReason}, http.StatusNotFound, errcodes.AttendantNotFound)
	}
	if n := e.count(`select count(*) from users where id in ($1, $2) and status = 'active'`, e.driver.userID, e.admin.userID); n != 2 {
		t.Error("a non-attendant was suspended")
	}
	if rec := e.serve(jsonReq("POST", revoke, map[string]any{"reason": attendReason}), e.driver.token); rec.Code != http.StatusForbidden {
		t.Errorf("driver revoke = %d, want 403", rec.Code)
	}
}

func TestListAttendants_OnlyThatPlace(t *testing.T) {
	e := newAdminLotEnv(t)
	north, south := e.newPlace("Parqueo Norte"), e.newPlace("Parqueo Sur")
	e.layoutOK("POST", attendantsPath(north), inviteBody("n1@example.com"), http.StatusCreated)
	e.clk.Advance(time.Minute)
	e.layoutOK("POST", attendantsPath(north), inviteBody("n2@example.com"), http.StatusCreated)
	e.layoutOK("POST", attendantsPath(south), inviteBody("s1@example.com"), http.StatusCreated)

	emails := func(place string) []string {
		status, body := e.layoutCall("GET", attendantsPath(place), nil)
		if status != http.StatusOK {
			t.Fatalf("list = %d %v", status, body)
		}
		var out []string
		for _, r := range body["data"].([]any) {
			m := r.(map[string]any)
			out = append(out, fmt.Sprint(m["email"]))
			if m["status"] != "pending_verification" {
				t.Errorf("row = %v", m)
			}
		}
		return out
	}
	if got := emails(north); !slices.Equal(got, []string{"n2@example.com", "n1@example.com"}) {
		t.Errorf("north = %v, want newest first", got)
	}
	if got := emails(south); !slices.Equal(got, []string{"s1@example.com"}) {
		t.Errorf("south = %v", got)
	}
	if got := emails(e.newPlace("Vacío")); len(got) != 0 {
		t.Errorf("empty place = %v", got)
	}
	e.layoutRefused("GET", attendantsPath("00000000-0000-0000-0000-000000000000"), nil, http.StatusNotFound, errcodes.OverflowPlaceNotFound)
	if rec := e.serve(jsonReq("GET", attendantsPath(north), nil), e.driver.token); rec.Code != http.StatusForbidden {
		t.Errorf("driver list = %d, want 403", rec.Code)
	}
	// A retired place still lists its attendants.
	e.layoutOK("POST", placesPath+"/"+south+"/retire", map[string]any{"reason": "Closed for good"}, http.StatusOK)
	if got := emails(south); len(got) != 1 {
		t.Errorf("retired place list = %v", got)
	}
}

func TestAdminUsers_HidesAttendants(t *testing.T) {
	e := newAdminLotEnv(t)
	f := e.newFixture()
	att := f.attendant
	for _, role := range []string{"", "?role=driver", "?role=admin"} {
		status, body := e.layoutCall("GET", "/v1/admin/users"+role, nil)
		if status != http.StatusOK {
			t.Fatalf("list %q = %d %v", role, status, body)
		}
		for _, r := range body["data"].([]any) {
			if m := r.(map[string]any); m["id"] == att.public.String() || m["role"] == "attendant" {
				t.Errorf("list %q returned an attendant: %v", role, m)
			}
		}
	}
	e.layoutRefused("GET", "/v1/admin/users?role=attendant", nil, http.StatusUnprocessableEntity, errcodes.ValidationFailed)
	e.layoutRefused("GET", "/v1/admin/users/"+att.public.String(), nil, http.StatusNotFound, errcodes.UserNotFound)
	for _, act := range []string{"suspend", "reactivate"} {
		e.layoutRefused("POST", "/v1/admin/users/"+att.public.String()+"/"+act, map[string]any{"reason": attendReason}, http.StatusNotFound, errcodes.UserNotFound)
	}
	if n := e.count(`select count(*) from users where id = $1 and status = 'active'`, att.userID); n != 1 {
		t.Error("the attendant status changed")
	}
}
