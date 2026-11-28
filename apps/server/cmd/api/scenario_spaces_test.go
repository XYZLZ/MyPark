package main

import (
	"net/http"
	"reflect"
	"slices"
	"testing"

	"github.com/google/uuid"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/authz"
	"github.com/XYZLZ/MyPark/apps/server/internal/testsupport"
)

// publicSpace returns the public snapshot's entry for code, or nil, and the
// snapshot's block codes per level.
func (e *adminLotEnv) publicSpace(code string) (map[string]any, map[string][]string) {
	e.t.Helper()
	d := e.data("/v1/lots/" + e.publicID + "/spaces")
	layout := map[string][]string{}
	levels, _ := d["levels"].([]any)
	for _, l := range levels {
		lv, _ := l.(map[string]any)
		blocks, _ := lv["blocks"].([]any)
		for _, b := range blocks {
			bl, _ := b.(map[string]any)
			layout[lv["code"].(string)] = append(layout[lv["code"].(string)], bl["code"].(string))
		}
	}
	spaces, _ := d["spaces"].([]any)
	for _, s := range spaces {
		if sp, _ := s.(map[string]any); sp["code"] == code {
			return sp, layout
		}
	}
	return nil, layout
}

// Exit criterion of slice 1 (design section 11): an admin creates S001 in a
// new block; it appears in the public snapshot under its level; the sensor
// drives it; retiring it hides it and keeps its history.
func TestScenario_StaffSpaceLifecycle(t *testing.T) {
	e := newAdminLotEnv(t)
	dev := &deviceEnv{apiEnv: e.apiEnv, lotID: e.lotID}
	sensor := dev.device(authz.DeviceSensorGateway)

	block := e.layoutOK("POST", "/v1/admin/blocks",
		map[string]any{"level_id": e.levelPublicID("N1"), "code": "C", "name": "Bloque C", "sort": 3, "reason": "New block for staff"}, http.StatusCreated)
	created := e.layoutOK("POST", "/v1/admin/spaces",
		map[string]any{"code": "S001", "block_id": block["id"], "kind": "standard", "reason": "Staff space"}, http.StatusCreated)
	if created["code"] != "S001" {
		t.Fatalf("created = %v", created)
	}

	sp, layout := e.publicSpace("S001")
	want := map[string]any{"code": "S001", "state": "free", "kind": "standard", "level": "N1", "block": "C", "reserved": false}
	if !reflect.DeepEqual(sp, want) {
		t.Errorf("public S001 = %v, want %v", sp, want)
	}
	if !slices.Contains(layout["N1"], "C") {
		t.Errorf("public layout N1 = %v, want block C", layout["N1"])
	}

	for _, occupied := range []bool{true, false} {
		rec := dev.send(sensor, dev.eventBody(uuid.New(), "sensor.space_changed", sensorPayload("S001", occupied)))
		if data := dataOf(t, rec); data != `{"result":"ack"}` {
			t.Errorf("sensor occupied=%v = %s, want ack", occupied, data)
		}
	}
	if sp, _ := e.publicSpace("S001"); sp["state"] != "free" {
		t.Errorf("S001 after the sensor = %v, want free", sp)
	}

	if status, resp := e.retireSpace("S001"); status != http.StatusOK {
		t.Fatalf("retire = %d %v", status, resp)
	}
	sp, layout = e.publicSpace("S001")
	if sp != nil || slices.Contains(layout["N1"], "C") {
		t.Errorf("after retire: S001 = %v, N1 blocks = %v; want both gone", sp, layout["N1"])
	}
	if _, body := e.spacesPage("?status=retired"); !reflect.DeepEqual(pageCodes(body), []string{"S001"}) {
		t.Errorf("admin retired list = %v", pageCodes(body))
	}
	testsupport.AssertAudited(t, e.db.Super, "space.created", "S001")
	testsupport.AssertAudited(t, e.db.Super, "space.retired", "S001")
	// The history stays: the row and its sensor reading are kept.
	var events int
	if err := e.db.Super.QueryRow(t.Context(),
		`select count(*) from device_events where payload->>'space_code' = 'S001'`).Scan(&events); err != nil {
		t.Fatal(err)
	}
	if events != 2 {
		t.Errorf("device events for S001 = %d, want 2", events)
	}

	_, body := e.layoutCall("GET", "/v1/admin/levels", nil)
	levels, _ := body["data"].([]any)
	n1, _ := levels[0].(map[string]any)
	var c map[string]any
	for _, b := range blocksOf(n1) {
		if b["code"] == "C" {
			c = b
		}
	}
	if n1["code"] != "N1" || c == nil || c["live_spaces"] != 0.0 || c["retired_at"] != nil {
		t.Errorf("N1/C = %v in %v", c, n1["code"])
	}
}
