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

func TestAdminSpaces_List(t *testing.T) {
	e := newAdminLotEnv(t)
	if _, err := e.db.App.Exec(t.Context(),
		`update spaces set sensor_state = 'occupied', sensor_updated_at = $2 where lot_id = $1 and code = 'E002'`,
		e.lotID, e.clk.Now()); err != nil {
		t.Fatal(err)
	}
	rec := e.serve(jsonReq("GET", "/v1/admin/spaces", nil), e.admin.token)
	body := decodeBody(t, rec)
	rows, _ := body["data"].([]any)
	if rec.Code != http.StatusOK || len(rows) != 280 {
		t.Fatalf("status = %d, %d rows, want 200 and 280", rec.Code, len(rows))
	}
	first, _ := rows[0].(map[string]any)
	if first["code"] != "E001" || first["kind"] != "standard" || first["status"] != "free" || first["sensor_state"] != nil {
		t.Errorf("first = %v", first)
	}
	second, _ := rows[1].(map[string]any)
	if second["code"] != "E002" || second["sensor_state"] != "occupied" || second["sensor_updated_at"] == nil {
		t.Errorf("second = %v", second)
	}
	if rec := e.serve(jsonReq("GET", "/v1/admin/spaces", nil), e.driver.token); rec.Code != http.StatusForbidden {
		t.Errorf("driver status = %d, want 403", rec.Code)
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
