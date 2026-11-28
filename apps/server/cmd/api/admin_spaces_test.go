package main

import (
	"fmt"
	"net/http"
	"reflect"
	"testing"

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
