package main

import (
	"fmt"
	"net/http"
	"reflect"
	"slices"
	"testing"
	"time"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/authz"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/errcodes"
	"github.com/XYZLZ/MyPark/apps/server/internal/testsupport"
)

func (e *adminLotEnv) spaceCall(token, code, action string, body any) (int, map[string]any) {
	e.t.Helper()
	rec := e.serve(jsonReq("POST", "/v1/admin/spaces/"+code+"/"+action, body), token)
	return rec.Code, decodeBody(e.t, rec)
}

func (e *adminLotEnv) setService(code, action string) map[string]any {
	e.t.Helper()
	status, body := e.spaceCall(e.admin.token, code, action, map[string]any{"reason": "Test reason"})
	if status != http.StatusOK {
		e.t.Fatalf("%s %s = %d %v", action, code, status, body)
	}
	d, _ := body["data"].(map[string]any)
	return d
}

func (e *adminLotEnv) auditCount(action string) int {
	e.t.Helper()
	var n int
	if err := e.db.Super.QueryRow(e.t.Context(), `select count(*) from audit_log where action = $1`, action).Scan(&n); err != nil {
		e.t.Fatal(err)
	}
	return n
}

func (e *adminLotEnv) spacesPage(query string) (int, map[string]any) {
	e.t.Helper()
	rec := e.serve(jsonReq("GET", "/v1/admin/spaces"+query, nil), e.admin.token)
	return rec.Code, decodeBody(e.t, rec)
}

func pageCodes(body map[string]any) []string {
	rows, _ := body["data"].([]any)
	out := make([]string, len(rows))
	for i, r := range rows {
		out[i], _ = r.(map[string]any)["code"].(string)
	}
	return out
}

func nextCursor(body map[string]any) any {
	meta, _ := body["meta"].(map[string]any)
	page, _ := meta["page"].(map[string]any)
	return page["next_cursor"]
}

func TestAdminSpaces_List(t *testing.T) {
	e := newAdminLotEnv(t)
	if _, err := e.db.App.Exec(t.Context(),
		`update spaces set sensor_state = 'occupied', sensor_updated_at = $2 where lot_id = $1 and code = 'E002'`,
		e.lotID, e.clk.Now()); err != nil {
		t.Fatal(err)
	}
	status, body := e.spacesPage("")
	rows, _ := body["data"].([]any)
	if status != http.StatusOK || len(rows) != 50 {
		t.Fatalf("default page: status = %d, %d rows, want 200 and 50", status, len(rows))
	}
	first, _ := rows[0].(map[string]any)
	if first["code"] != "E001" || first["kind"] != "standard" || first["status"] != "free" || first["sensor_state"] != nil {
		t.Errorf("first = %v", first)
	}
	second, _ := rows[1].(map[string]any)
	if second["code"] != "E002" || second["sensor_state"] != "occupied" || second["sensor_updated_at"] == nil {
		t.Errorf("second = %v", second)
	}

	var sizes []int
	var all []string
	query := "?limit=100"
	for range 5 {
		status, body := e.spacesPage(query)
		if status != http.StatusOK {
			t.Fatalf("%s = %d %v", query, status, body)
		}
		codes := pageCodes(body)
		sizes = append(sizes, len(codes))
		all = append(all, codes...)
		next, _ := nextCursor(body).(string)
		if next == "" {
			if nextCursor(body) != nil {
				t.Errorf("last page next_cursor = %v, want null", nextCursor(body))
			}
			break
		}
		query = "?limit=100&cursor=" + next
	}
	if !reflect.DeepEqual(sizes, []int{100, 100, 80}) {
		t.Fatalf("page sizes = %v, want [100 100 80]", sizes)
	}
	for i := 1; i < len(all); i++ {
		if all[i] <= all[i-1] {
			t.Fatalf("codes not strictly increasing at %d: %s after %s", i, all[i], all[i-1])
		}
	}
	if rec := e.serve(jsonReq("GET", "/v1/admin/spaces", nil), e.driver.token); rec.Code != http.StatusForbidden {
		t.Errorf("driver status = %d, want 403", rec.Code)
	}
}

func TestAdminSpaces_Filters(t *testing.T) {
	e := newAdminLotEnv(t)
	e.setService("E010", "out-of-service")
	if _, body := e.spacesPage("?status=out_of_service"); !reflect.DeepEqual(pageCodes(body), []string{"E010"}) {
		t.Errorf("status=out_of_service = %v", pageCodes(body))
	}
	_, body := e.spacesPage("?q=e01")
	want := []string{"E010", "E011", "E012", "E013", "E014", "E015", "E016", "E017", "E018", "E019"}
	if !reflect.DeepEqual(pageCodes(body), want) {
		t.Errorf("q=e01 = %v, want %v", pageCodes(body), want)
	}
	if _, body := e.spacesPage("?q=E01&status=free"); len(pageCodes(body)) != 9 {
		t.Errorf("q=E01&status=free = %v, want 9 rows", pageCodes(body))
	}
}

func TestAdminSpaces_BadQuery(t *testing.T) {
	e := newAdminLotEnv(t)
	for _, tt := range []struct{ query, want string }{
		{"?status=busy", "status:oneof"},
		{"?q=E_1", "q:pattern"},
		{"?q=12345678901", "q:pattern"},
		{"?cursor=!!", "cursor:cursor"},
		{"?limit=101", "limit:max"},
	} {
		status, body := e.spacesPage(tt.query)
		if status != http.StatusUnprocessableEntity || !hasFieldError(body, tt.want) {
			t.Errorf("%s = %d %v, want 422 %s", tt.query, status, body, tt.want)
		}
	}
}

func TestAdminSpaces_OutOfServiceRecomputes(t *testing.T) {
	e := newAdminLotEnv(t)
	before := e.data("/v1/lots/" + e.publicID + "/availability")
	d := &deviceEnv{apiEnv: e.apiEnv, lotID: e.lotID}
	lotCh, spaceCh := d.listen("lot_changed"), d.listen("space_changed")

	got := e.setService("E010", "out-of-service")
	if got["code"] != "E010" || got["status"] != "out_of_service" {
		t.Errorf("data = %v", got)
	}
	after := e.data("/v1/lots/" + e.publicID + "/availability")
	if after["effective_capacity"] != 279.0 || after["version"] != before["version"].(float64)+1 {
		t.Errorf("availability = %v, before %v", after, before)
	}
	wantLot := []string{fmt.Sprintf("%d:%d", e.lotID, int64(after["version"].(float64)))}
	if got := lotCh.drain(); !reflect.DeepEqual(got, wantLot) {
		t.Errorf("lot_changed = %v, want %v", got, wantLot)
	}
	wantSpace := []string{fmt.Sprintf("%d:E010:out_of_service", e.lotID)}
	if got := spaceCh.drain(); !reflect.DeepEqual(got, wantSpace) {
		t.Errorf("space_changed = %v, want %v", got, wantSpace)
	}
	row := testsupport.AssertAudited(t, e.db.Super, "space.out_of_service", "E010")
	if row.ActorKind != "admin" || row.Reason != "Test reason" ||
		!reflect.DeepEqual(row.Before, map[string]any{"status": "free"}) ||
		!reflect.DeepEqual(row.After, map[string]any{"status": "out_of_service"}) {
		t.Errorf("audit = %+v", row)
	}
	testsupport.AssertOccupancyInvariant(t, e.db.Super, e.lotID)
}

func TestAdminSpaces_InServiceUsesSensor(t *testing.T) {
	e := newAdminLotEnv(t)
	if _, err := e.db.App.Exec(t.Context(),
		`update spaces set status = 'out_of_service', sensor_state = 'occupied' where lot_id = $1 and code = 'E010'`, e.lotID); err != nil {
		t.Fatal(err)
	}
	if got := e.setService("E010", "in-service"); got["status"] != "occupied" || got["sensor_state"] != "occupied" {
		t.Errorf("sensor occupied: data = %v", got)
	}
	if _, err := e.db.App.Exec(t.Context(),
		`update spaces set status = 'out_of_service', sensor_state = null where lot_id = $1 and code = 'E011'`, e.lotID); err != nil {
		t.Fatal(err)
	}
	if got := e.setService("E011", "in-service"); got["status"] != "free" || got["sensor_state"] != nil {
		t.Errorf("sensor null: data = %v", got)
	}
	row := testsupport.AssertAudited(t, e.db.Super, "space.in_service", "E011")
	if row.Before["status"] != "out_of_service" || row.After["status"] != "free" {
		t.Errorf("audit = %+v", row)
	}
	testsupport.AssertOccupancyInvariant(t, e.db.Super, e.lotID)
}

func TestAdminSpaces_OccupiedCanGoOut(t *testing.T) {
	e := newAdminLotEnv(t)
	e.newFixture().seedReservation(false)
	if _, err := e.db.App.Exec(t.Context(),
		`update spaces set status = 'occupied', sensor_state = 'occupied' where lot_id = $1 and code = 'E010'`, e.lotID); err != nil {
		t.Fatal(err)
	}
	if got := e.setService("E010", "out-of-service"); got["status"] != "out_of_service" {
		t.Errorf("data = %v", got)
	}
	var confirmed int
	if err := e.db.Super.QueryRow(t.Context(), `select count(*) from reservations where status = 'confirmed'`).Scan(&confirmed); err != nil {
		t.Fatal(err)
	}
	if confirmed != 1 {
		t.Errorf("%d confirmed reservations, want 1 untouched", confirmed)
	}
	testsupport.AssertOccupancyInvariant(t, e.db.Super, e.lotID)
}

func TestAdminSpaces_Errors(t *testing.T) {
	e := newAdminLotEnv(t)
	reason := map[string]any{"reason": "Test reason"}
	for _, code := range []string{"Z999", "e010"} {
		status, body := e.spaceCall(e.admin.token, code, "out-of-service", reason)
		if status != http.StatusNotFound || errCode(body) != string(errcodes.SpaceNotFound) {
			t.Errorf("%s: got %d %v, want 404 space.not_found", code, status, body)
		}
	}
	status, body := e.spaceCall(e.admin.token, "E010", "out-of-service", map[string]any{})
	if status != http.StatusUnprocessableEntity || errCode(body) != string(errcodes.AdminReasonRequired) {
		t.Errorf("no reason: got %d %v", status, body)
	}
	if status, body := e.spaceCall(e.driver.token, "E010", "out-of-service", reason); status != http.StatusForbidden {
		t.Errorf("driver: got %d %v", status, body)
	}
	if n := e.auditCount("space.out_of_service"); n != 0 {
		t.Errorf("%d audit rows after rejected requests, want 0", n)
	}

	e.setService("E010", "out-of-service")
	v1 := e.data("/v1/lots/" + e.publicID + "/availability")["version"]
	e.setService("E010", "out-of-service") // repeat
	if v2 := e.data("/v1/lots/" + e.publicID + "/availability")["version"]; v2 != v1 {
		t.Errorf("version %v after repeat, want %v", v2, v1)
	}
	if n := e.auditCount("space.out_of_service"); n != 1 {
		t.Errorf("%d audit rows after a repeat, want 1", n)
	}
	e.setService("E010", "in-service")
	e.setService("E010", "in-service")
	if n := e.auditCount("space.in_service"); n != 1 {
		t.Errorf("%d in_service rows after a repeat, want 1", n)
	}
}

// An in-service call on a space that is not out of service changes nothing,
// even when the sensor disagrees with the status.
func TestAdminSpaces_InServiceOnServingSpaceIsNoop(t *testing.T) {
	e := newAdminLotEnv(t)
	if _, err := e.db.App.Exec(t.Context(),
		`update spaces set status = 'free', sensor_state = 'occupied' where lot_id = $1 and code = 'E010'`, e.lotID); err != nil {
		t.Fatal(err)
	}
	before := e.data("/v1/lots/" + e.publicID + "/availability")["version"]
	if got := e.setService("E010", "in-service"); got["status"] != "free" {
		t.Errorf("data = %v, want status free", got)
	}
	var status string
	if err := e.db.Super.QueryRow(t.Context(), `select status from spaces where lot_id = $1 and code = 'E010'`, e.lotID).Scan(&status); err != nil {
		t.Fatal(err)
	}
	if status != "free" {
		t.Errorf("stored status = %q, want free", status)
	}
	if after := e.data("/v1/lots/" + e.publicID + "/availability")["version"]; after != before {
		t.Errorf("version %v, want %v", after, before)
	}
	if n := e.auditCount("space.in_service"); n != 0 {
		t.Errorf("%d in_service audit rows, want 0", n)
	}
}

// A retired space is archived read-only: neither toggle touches it, and the
// row and the audit trail stay as they were.
func TestAdminSpaces_ToggleRetired(t *testing.T) {
	e := newAdminLotEnv(t)
	if _, err := e.db.Super.Exec(t.Context(),
		`update spaces set retired_at = $2 where lot_id = $1 and code = 'E003'`, e.lotID, e.clk.Now()); err != nil {
		t.Fatal(err)
	}
	reason := map[string]any{"reason": "Test reason"}
	for _, action := range []string{"out-of-service", "in-service"} {
		status, body := e.spaceCall(e.admin.token, "E003", action, reason)
		if status != http.StatusConflict || errCode(body) != string(errcodes.SpaceRetired) {
			t.Errorf("%s: got %d %v, want 409 space.retired", action, status, body)
		}
	}
	var st string
	if err := e.db.Super.QueryRow(t.Context(),
		`select status from spaces where lot_id = $1 and code = 'E003'`, e.lotID).Scan(&st); err != nil || st != "free" {
		t.Errorf("E003 status = %q, %v, want free", st, err)
	}
	if n := e.auditCount("space.out_of_service") + e.auditCount("space.in_service"); n != 0 {
		t.Errorf("audit rows = %d, want 0", n)
	}
}

const spaceReason = "Space layout reason"

// spaceBody is a create body; an empty code is left out.
func spaceBody(code, blockID, kind string) map[string]any {
	b := map[string]any{"block_id": blockID, "kind": kind, "reason": spaceReason}
	if code != "" {
		b["code"] = code
	}
	return b
}

// retireSpace posts a retire with the test reason.
func (e *adminLotEnv) retireSpace(code string) (int, map[string]any) {
	e.t.Helper()
	return e.spaceCall(e.admin.token, code, "retire", map[string]any{"reason": spaceReason})
}

// liveCapacity returns the stored lot capacity and the live space count.
func (e *adminLotEnv) liveCapacity() (capacity int, live int) {
	e.t.Helper()
	if err := e.db.Super.QueryRow(e.t.Context(),
		`select l.capacity, (select count(*) from spaces s where s.lot_id = l.id and s.retired_at is null)::int
		 from lots l where l.id = $1`, e.lotID).Scan(&capacity, &live); err != nil {
		e.t.Fatal(err)
	}
	return capacity, live
}

func layoutRef(row map[string]any, key string) (code, name, id string) {
	ref, _ := row[key].(map[string]any)
	code, _ = ref["code"].(string)
	name, _ = ref["name"].(string)
	id, _ = ref["id"].(string)
	return code, name, id
}

func errDetails(resp map[string]any) map[string]any {
	errObj, _ := resp["error"].(map[string]any)
	d, _ := errObj["details"].(map[string]any)
	return d
}

func TestCreateSpace_Codes(t *testing.T) {
	e := newAdminLotEnv(t)
	n1c := e.newBlock(e.levelPublicID("N1"), "C")["id"].(string)

	created := e.layoutOK("POST", "/v1/admin/spaces", spaceBody("s-01 ", n1c, "standard"), http.StatusCreated)
	if created["code"] != "S-01" || created["kind"] != "standard" || created["status"] != "free" ||
		created["sensor_state"] != nil || created["retired_at"] != nil {
		t.Fatalf("created = %v", created)
	}
	if code, name, id := layoutRef(created, "block"); code != "C" || name != "Block C" || id != n1c {
		t.Errorf("block = %v", created["block"])
	}
	if code, name, id := layoutRef(created, "level"); code != "N1" || name != "Nivel 1" || id != e.levelPublicID("N1") {
		t.Errorf("level = %v", created["level"])
	}

	for _, tt := range []struct{ name, code string }{
		{"non-ascii letter", "ÑA1"},
		{"11 characters", "ABCDEFGHIJK"},
		{"underscore", "S_1"},
		{"blank", "   "},
	} {
		status, resp := e.layoutCall("POST", "/v1/admin/spaces", spaceBody(tt.code, n1c, "standard"))
		if status != http.StatusUnprocessableEntity || !hasFieldError(resp, "code:pattern") {
			t.Errorf("%s %q = %d %v, want 422 code:pattern", tt.name, tt.code, status, resp)
		}
	}
	for _, code := range []string{"E001", "e001", " S-01"} {
		e.layoutRefused("POST", "/v1/admin/spaces", spaceBody(code, n1c, "standard"), http.StatusConflict, errcodes.SpaceCodeTaken)
	}
	// A retired code is never reused.
	if status, resp := e.retireSpace("S-01"); status != http.StatusOK {
		t.Fatalf("retire S-01 = %d %v", status, resp)
	}
	e.layoutRefused("POST", "/v1/admin/spaces", spaceBody("S-01", n1c, "standard"), http.StatusConflict, errcodes.SpaceCodeTaken)

	// A retired block, an unknown block and another lot's block.
	n1d := e.newBlock(e.levelPublicID("N1"), "D")["id"].(string)
	e.layoutOK("POST", "/v1/admin/blocks/"+n1d+"/retire", map[string]any{"reason": layoutReason}, http.StatusOK)
	e.layoutRefused("POST", "/v1/admin/spaces", spaceBody("S-02", n1d, "standard"), http.StatusConflict, errcodes.BlockRetired)
	e.layoutRefused("POST", "/v1/admin/spaces", spaceBody("S-02", "00000000-0000-0000-0000-000000000000", "standard"),
		http.StatusNotFound, errcodes.BlockNotFound)
	var foreign string
	if err := e.db.Super.QueryRow(t.Context(), `
		with l as (insert into lots (slug, name, address, capacity) values ('other-lot', 'Other', 'Somewhere', 1) returning id),
		     lv as (insert into lot_levels (lot_id, code, name, sort) select id, 'N1', 'Nivel 1', 1 from l returning id)
		insert into lot_blocks (level_id, code, name, sort) select id, 'A', 'Bloque A', 1 from lv returning public_id::text`).Scan(&foreign); err != nil {
		t.Fatal(err)
	}
	e.layoutRefused("POST", "/v1/admin/spaces", spaceBody("S-02", foreign, "standard"), http.StatusNotFound, errcodes.BlockNotFound)

	// Body validation.
	for _, tt := range []struct {
		name string
		body map[string]any
		want string
	}{
		{"bad block id", spaceBody("S-02", "nope", "standard"), "block_id:uuid"},
		{"bad kind", spaceBody("S-02", n1c, "vip"), "kind:oneof"},
		{"no kind", map[string]any{"code": "S-02", "block_id": n1c, "reason": spaceReason}, "kind:required"},
		{"no block", map[string]any{"code": "S-02", "kind": "standard", "reason": spaceReason}, "block_id:required"},
		{"no code", spaceBody("", n1c, "standard"), "code:required"},
		{"unknown field", map[string]any{"code": "S-02", "block_id": n1c, "kind": "standard", "reason": spaceReason, "status": "free"}, "status:unknown_field"},
	} {
		status, resp := e.layoutCall("POST", "/v1/admin/spaces", tt.body)
		if status != http.StatusUnprocessableEntity || !hasFieldError(resp, tt.want) {
			t.Errorf("%s = %d %v, want 422 %s", tt.name, status, resp, tt.want)
		}
	}
	e.layoutRefused("POST", "/v1/admin/spaces", map[string]any{"code": "S-02", "block_id": n1c, "kind": "standard"},
		http.StatusUnprocessableEntity, errcodes.AdminReasonRequired)
	if n := e.auditCount("space.created"); n != 1 {
		t.Errorf("%d space.created rows after one success, want 1", n)
	}
	if rec := e.serve(jsonReq("POST", "/v1/admin/spaces", spaceBody("S-03", n1c, "standard")), e.driver.token); rec.Code != http.StatusForbidden {
		t.Errorf("driver status = %d, want 403", rec.Code)
	}
}

// The lot holds at most 1000 live spaces; retired ones do not count.
func TestCreateSpace_Limit(t *testing.T) {
	e := newAdminLotEnv(t)
	n4b := e.blockPublicID("N4", "B")
	if _, err := e.db.Super.Exec(t.Context(), `
		insert into spaces (lot_id, code, block_id)
		select $1, 'X' || lpad(n::text, 3, '0'), (select b.id from lot_blocks b where b.public_id = $2)
		from generate_series(1, 720) n`, e.lotID, n4b); err != nil {
		t.Fatal(err)
	}
	resp := e.layoutRefused("POST", "/v1/admin/spaces", spaceBody("S001", n4b, "standard"), http.StatusConflict, errcodes.LayoutLimitReached)
	if d := errDetails(resp); d["limit"] != 1000.0 {
		t.Errorf("details = %v, want limit 1000", d)
	}
	if _, err := e.db.Super.Exec(t.Context(), `update spaces set retired_at = $2 where lot_id = $1 and code = 'X001'`, e.lotID, e.clk.Now()); err != nil {
		t.Fatal(err)
	}
	e.layoutOK("POST", "/v1/admin/spaces", spaceBody("S001", n4b, "standard"), http.StatusCreated)
}

func TestCreateSpace_Capacity(t *testing.T) {
	e := newAdminLotEnv(t)
	n1c := e.newBlock(e.levelPublicID("N1"), "C")["id"].(string)
	before := e.data("/v1/lots/" + e.publicID + "/availability")
	d := &deviceEnv{apiEnv: e.apiEnv, lotID: e.lotID}
	lotCh, layoutCh := d.listen("lot_changed"), d.listen("space_layout_changed")

	e.layoutOK("POST", "/v1/admin/spaces", spaceBody("S001", n1c, "accessible"), http.StatusCreated)

	after := e.data("/v1/lots/" + e.publicID + "/availability")
	if after["capacity"] != 281.0 || after["effective_capacity"] != 281.0 || after["version"] != before["version"].(float64)+1 {
		t.Errorf("availability = %v, before %v", after, before)
	}
	_, lot := e.send("GET", e.admin.token, nil)
	if got := lot["data"].(map[string]any)["capacity"]; got != 281.0 {
		t.Errorf("admin lot capacity = %v, want 281", got)
	}
	wantLot := []string{fmt.Sprintf("%d:%d", e.lotID, int64(after["version"].(float64)))}
	if got := lotCh.drain(); !reflect.DeepEqual(got, wantLot) {
		t.Errorf("lot_changed = %v, want %v", got, wantLot)
	}
	if got := layoutCh.drain(); !reflect.DeepEqual(got, []string{fmt.Sprint(e.lotID)}) {
		t.Errorf("space_layout_changed = %v, want one for the lot", got)
	}
	row := testsupport.AssertAudited(t, e.db.Super, "space.created", "S001")
	if row.ActorKind != "admin" || row.Reason != spaceReason || row.Before != nil ||
		!reflect.DeepEqual(row.After, map[string]any{"code": "S001", "level": "N1", "block": "C", "kind": "accessible", "capacity": 281.0}) {
		t.Errorf("audit = %+v", row)
	}
	testsupport.AssertOccupancyInvariant(t, e.db.Super, e.lotID)
}

func TestUpdateSpace(t *testing.T) {
	e := newAdminLotEnv(t)
	d := &deviceEnv{apiEnv: e.apiEnv, lotID: e.lotID}
	layoutCh := d.listen("space_layout_changed")
	n1b := e.blockPublicID("N1", "B")
	patch := func(code string, body map[string]any) (int, map[string]any) {
		return e.layoutCall("PATCH", "/v1/admin/spaces/"+code, body)
	}
	body := map[string]any{"block_id": n1b, "kind": "accessible", "reason": "Move E001 next to the ramp"}
	status, resp := patch("E001", body)
	got, _ := resp["data"].(map[string]any)
	if status != http.StatusOK || got["code"] != "E001" || got["kind"] != "accessible" {
		t.Fatalf("patch = %d %v", status, resp)
	}
	if code, _, id := layoutRef(got, "block"); code != "B" || id != n1b {
		t.Errorf("block = %v", got["block"])
	}
	row := testsupport.AssertAudited(t, e.db.Super, "space.updated", "E001")
	if row.Reason != "Move E001 next to the ramp" ||
		!reflect.DeepEqual(row.Before, map[string]any{"level": "N1", "block": "A", "kind": "standard"}) ||
		!reflect.DeepEqual(row.After, map[string]any{"level": "N1", "block": "B", "kind": "accessible"}) {
		t.Errorf("audit = %+v", row)
	}
	if got := layoutCh.drain(); len(got) != 1 {
		t.Errorf("space_layout_changed = %v, want one", got)
	}
	// The same body changes nothing: no audit row, no notification.
	if status, resp := patch("E001", body); status != http.StatusOK {
		t.Fatalf("repeat = %d %v", status, resp)
	}
	if n := e.auditCount("space.updated"); n != 1 {
		t.Errorf("%d space.updated rows after a repeat, want 1", n)
	}
	if got := layoutCh.drain(); len(got) != 0 {
		t.Errorf("space_layout_changed after a repeat = %v, want none", got)
	}
	// A kind change alone notifies too (the snapshot carries kind); an
	// out-of-service space may change its kind (preflight F27).
	e.setService("E002", "out-of-service")
	if status, resp := patch("E002", map[string]any{"block_id": e.blockPublicID("N1", "A"), "kind": "accessible", "reason": spaceReason}); status != http.StatusOK {
		t.Fatalf("kind on out of service = %d %v", status, resp)
	}
	if got := layoutCh.drain(); len(got) != 1 {
		t.Errorf("space_layout_changed after a kind change = %v, want one", got)
	}
	if capacity, _ := e.liveCapacity(); capacity != 280 {
		t.Errorf("capacity = %d after edits, want 280", capacity)
	}

	// Refusals.
	n1c := e.newBlock(e.levelPublicID("N1"), "C")["id"].(string)
	e.layoutOK("POST", "/v1/admin/blocks/"+n1c+"/retire", map[string]any{"reason": layoutReason}, http.StatusOK)
	e.layoutRefused("PATCH", "/v1/admin/spaces/E003", map[string]any{"block_id": n1c, "kind": "standard", "reason": spaceReason},
		http.StatusConflict, errcodes.BlockRetired)
	e.layoutRefused("PATCH", "/v1/admin/spaces/E003", map[string]any{"block_id": "00000000-0000-0000-0000-000000000000", "kind": "standard", "reason": spaceReason},
		http.StatusNotFound, errcodes.BlockNotFound)
	e.layoutRefused("PATCH", "/v1/admin/spaces/Z999", body, http.StatusNotFound, errcodes.SpaceNotFound)
	e.layoutRefused("PATCH", "/v1/admin/spaces/e003", body, http.StatusNotFound, errcodes.SpaceNotFound)
	if status, resp := patch("E003", map[string]any{"code": "E999", "block_id": n1b, "kind": "standard", "reason": spaceReason}); status != http.StatusUnprocessableEntity ||
		!hasFieldError(resp, "code:unknown_field") {
		t.Errorf("code in PATCH = %d %v, want 422 code:unknown_field", status, resp)
	}
	if status, resp := e.retireSpace("E003"); status != http.StatusOK {
		t.Fatalf("retire = %d %v", status, resp)
	}
	e.layoutRefused("PATCH", "/v1/admin/spaces/E003", body, http.StatusConflict, errcodes.SpaceRetired)
	if n := e.auditCount("space.updated"); n != 2 {
		t.Errorf("%d space.updated rows, want 2", n)
	}
}

func TestRetireSpace_Refusals(t *testing.T) {
	e := newAdminLotEnv(t)
	refused := func(code string, want errcodes.Code) {
		t.Helper()
		status, resp := e.retireSpace(code)
		if status != http.StatusConflict || errCode(resp) != string(want) {
			t.Errorf("retire %s = %d %v, want 409 %s", code, status, resp, want)
		}
	}
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := e.db.Super.Exec(t.Context(), sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	exec(`update spaces set status = 'occupied', sensor_state = 'occupied' where lot_id = $1 and code = 'E010'`, e.lotID)
	refused("E010", errcodes.SpaceOccupied)
	exec(`update spaces set status = 'out_of_service', sensor_state = 'occupied' where lot_id = $1 and code = 'E011'`, e.lotID)
	refused("E011", errcodes.SpaceOccupied)
	exec(`update spaces set status = 'free', sensor_state = 'occupied' where lot_id = $1 and code = 'E012'`, e.lotID)
	refused("E012", errcodes.SpaceOccupied)

	if status, resp := e.retireSpace("E013"); status != http.StatusOK {
		t.Fatalf("retire E013 = %d %v", status, resp)
	}
	refused("E013", errcodes.SpaceRetired)
	if status, resp := e.retireSpace("Z999"); status != http.StatusNotFound || errCode(resp) != string(errcodes.SpaceNotFound) {
		t.Errorf("unknown = %d %v", status, resp)
	}
	if status, resp := e.spaceCall(e.admin.token, "E014", "retire", map[string]any{}); status != http.StatusUnprocessableEntity ||
		errCode(resp) != string(errcodes.AdminReasonRequired) {
		t.Errorf("no reason = %d %v", status, resp)
	}
	if status, _ := e.spaceCall(e.driver.token, "E014", "retire", map[string]any{"reason": spaceReason}); status != http.StatusForbidden {
		t.Errorf("driver = %d, want 403", status)
	}

	// The last live space stays.
	exec(`update spaces set retired_at = $2 where lot_id = $1 and code <> 'E001'`, e.lotID, e.clk.Now())
	exec(`update lots set capacity = 1 where id = $1`, e.lotID)
	refused("E001", errcodes.SpaceLastSpace)
	if n := e.auditCount("space.retired"); n != 1 {
		t.Errorf("%d space.retired rows, want 1 (E013)", n)
	}
}

// A window in the admin env's future (its clock is 2026-11-20 12:00).
var (
	overCapStart = time.Date(2026, 11, 21, 10, 0, 0, 0, time.UTC)
	overCapEnd   = overCapStart.Add(35 * time.Minute)
)

func TestRetireSpace_OverCap(t *testing.T) {
	e := newAdminLotEnv(t)
	// A past slot over the cap does not count; the first future one does.
	past := e.clk.Now().Add(-time.Hour).Truncate(5 * time.Minute)
	testsupport.HoldSlots(t, e.db, e.lotID, past, past.Add(5*time.Minute), 84)
	testsupport.HoldSlots(t, e.db, e.lotID, overCapStart, overCapEnd, 83)
	testsupport.HoldSlots(t, e.db, e.lotID, overCapStart.Add(10*time.Minute), overCapStart.Add(15*time.Minute), 84)
	before := e.data("/v1/lots/" + e.publicID + "/availability")

	status, resp := e.retireSpace("E100")
	if status != http.StatusConflict || errCode(resp) != string(errcodes.SpaceRetireOverCap) {
		t.Fatalf("retire = %d %v, want 409 space.retire_over_cap", status, resp)
	}
	want := map[string]any{"slot_start": overCapStart.Add(10 * time.Minute).Format(time.RFC3339), "held": 84.0, "cap": 83.0}
	if d := errDetails(resp); !reflect.DeepEqual(d, want) {
		t.Errorf("details = %v, want %v", d, want)
	}
	if capacity, live := e.liveCapacity(); capacity != 280 || live != 280 {
		t.Errorf("capacity %d, live %d after a refused retire, want 280", capacity, live)
	}
	if after := e.data("/v1/lots/" + e.publicID + "/availability"); after["version"] != before["version"] {
		t.Errorf("version moved on a refused retire: %v -> %v", before["version"], after["version"])
	}
	if n := e.auditCount("space.retired"); n != 0 {
		t.Errorf("%d space.retired rows after a refusal, want 0", n)
	}

	// At most 83 everywhere ahead: the retire fits the lowered cap.
	testsupport.HoldSlots(t, e.db, e.lotID, overCapStart.Add(10*time.Minute), overCapStart.Add(15*time.Minute), 83)
	if status, resp := e.retireSpace("E100"); status != http.StatusOK {
		t.Fatalf("retire at the new cap = %d %v", status, resp)
	}

	// No policy in force yet (preflight F20): pct 0, so the cap check allows it.
	testsupport.HoldSlots(t, e.db, e.lotID, overCapStart, overCapEnd, 84)
	if _, err := e.db.Super.Exec(t.Context(),
		`update policy_versions set effective_from = $2 where lot_id = $1`, e.lotID, e.clk.Now().Add(24*time.Hour)); err != nil {
		t.Fatal(err)
	}
	if status, resp := e.retireSpace("E101"); status != http.StatusOK {
		t.Errorf("retire with no policy in force = %d %v, want 200", status, resp)
	}
}

// The cap check starts at the slot that holds now (now floored to 5 minutes),
// not at now: at 12:03 the 12:00 slot still counts.
func TestRetireSpace_OverCapCurrentSlot(t *testing.T) {
	e := newAdminLotEnv(t)
	slot := e.clk.Now().Truncate(5 * time.Minute)
	e.clk.Set(slot.Add(3 * time.Minute))
	e.admin = e.mint(userSpec{role: authz.RoleAdmin, status: "active"})
	testsupport.HoldSlots(t, e.db, e.lotID, slot, slot.Add(5*time.Minute), 84)
	status, resp := e.retireSpace("E100")
	if status != http.StatusConflict || errDetails(resp)["slot_start"] != slot.Format(time.RFC3339) {
		t.Errorf("retire = %d %v, want 409 at slot %s", status, resp, slot.Format(time.RFC3339))
	}
}

// Retiring an out-of-service space leaves the effective capacity and the cap
// unchanged, so it is allowed even with slots above the cap (preflight F10).
func TestRetireSpace_OutOfServiceKeepsCap(t *testing.T) {
	e := newAdminLotEnv(t)
	e.setService("E278", "out-of-service")
	if got := e.data("/v1/lots/" + e.publicID + "/availability")["effective_capacity"]; got != 279.0 {
		t.Fatalf("effective capacity before = %v, want 279", got)
	}
	testsupport.HoldSlots(t, e.db, e.lotID, overCapStart, overCapEnd, 84)
	before := e.data("/v1/lots/" + e.publicID + "/availability")
	dev := &deviceEnv{apiEnv: e.apiEnv, lotID: e.lotID}
	lotCh, layoutCh := dev.listen("lot_changed"), dev.listen("space_layout_changed")
	status, resp := e.retireSpace("E278")
	if status != http.StatusOK {
		t.Fatalf("retire = %d %v", status, resp)
	}
	if got := layoutCh.drain(); !reflect.DeepEqual(got, []string{fmt.Sprint(e.lotID)}) {
		t.Errorf("space_layout_changed = %v, want one for the lot", got)
	}
	if got := lotCh.drain(); len(got) != 1 {
		t.Errorf("lot_changed = %v, want one", got)
	}
	if v := e.data("/v1/lots/" + e.publicID + "/availability")["version"]; v != before["version"].(float64)+1 {
		t.Errorf("version = %v, want %v + 1", v, before["version"])
	}
	d, _ := resp["data"].(map[string]any)
	if d["code"] != "E278" || d["retired_at"] == nil || d["status"] != "out_of_service" {
		t.Errorf("data = %v", d)
	}
	after := e.data("/v1/lots/" + e.publicID + "/availability")
	if after["effective_capacity"] != 279.0 || after["capacity"] != 279.0 {
		t.Errorf("availability after = %v, want effective 279 and capacity 279", after)
	}
	row := testsupport.AssertAudited(t, e.db.Super, "space.retired", "E278")
	if row.Reason != spaceReason ||
		!reflect.DeepEqual(row.Before, map[string]any{"retired": false, "capacity": 280.0}) ||
		!reflect.DeepEqual(row.After, map[string]any{"retired": true, "capacity": 279.0}) {
		t.Errorf("audit = %+v", row)
	}
	testsupport.AssertOccupancyInvariant(t, e.db.Super, e.lotID)
}

func TestAdminSpaces_FiltersLayout(t *testing.T) {
	e := newAdminLotEnv(t)
	n2 := e.levelPublicID("N2")
	_, body := e.spacesPage("?limit=100&level=" + n2)
	codes := pageCodes(body)
	if len(codes) != 70 || codes[0] != "E071" || codes[69] != "E140" {
		t.Errorf("level N2 = %d codes %v", len(codes), codes)
	}
	rows, _ := body["data"].([]any)
	first, _ := rows[0].(map[string]any)
	if lc, ln, lid := layoutRef(first, "level"); lc != "N2" || ln != "Nivel 2" || lid != n2 {
		t.Errorf("level ref = %v", first["level"])
	}
	if bc, bn, _ := layoutRef(first, "block"); bc != "A" || bn != "Bloque A" {
		t.Errorf("block ref = %v", first["block"])
	}
	if v, ok := first["retired_at"]; !ok || v != nil {
		t.Errorf("retired_at = %v (present %v), want null", v, ok)
	}
	_, body = e.spacesPage("?limit=100&block=" + e.blockPublicID("N2", "B"))
	if codes := pageCodes(body); len(codes) != 35 || codes[0] != "E106" {
		t.Errorf("block N2/B = %v", codes)
	}
	_, body = e.spacesPage("?level=" + e.levelPublicID("N1") + "&block=" + e.blockPublicID("N2", "B"))
	if codes := pageCodes(body); len(codes) != 0 {
		t.Errorf("level N1 with block N2/B = %v, want none", codes)
	}

	if status, resp := e.retireSpace("E072"); status != http.StatusOK {
		t.Fatalf("retire = %d %v", status, resp)
	}
	_, body = e.spacesPage("?status=retired")
	if codes := pageCodes(body); !reflect.DeepEqual(codes, []string{"E072"}) {
		t.Errorf("status=retired = %v", codes)
	}
	rows, _ = body["data"].([]any)
	if len(rows) > 0 {
		if r, _ := rows[0].(map[string]any); r["retired_at"] == nil {
			t.Errorf("retired row = %v", r)
		}
	}
	_, body = e.spacesPage("?limit=100&level=" + n2)
	if codes := pageCodes(body); len(codes) != 69 || slices.Contains(codes, "E072") {
		t.Errorf("default list after retire = %d codes, E072 listed %v", len(codes), slices.Contains(codes, "E072"))
	}
	_, body = e.spacesPage("?q=E07&status=free")
	if codes := pageCodes(body); slices.Contains(codes, "E072") {
		t.Errorf("status=free lists the retired E072: %v", codes)
	}
	if status, resp := e.spacesPage("?level=00000000-0000-0000-0000-000000000000"); status != http.StatusOK || len(pageCodes(resp)) != 0 {
		t.Errorf("unknown level = %d %v, want 200 and no rows", status, resp)
	}
	for _, tt := range []struct{ query, want string }{
		{"?level=N2", "level:uuid"},
		{"?block=nope", "block:uuid"},
	} {
		status, body := e.spacesPage(tt.query)
		if status != http.StatusUnprocessableEntity || !hasFieldError(body, tt.want) {
			t.Errorf("%s = %d %v, want 422 %s", tt.query, status, body, tt.want)
		}
	}
}
