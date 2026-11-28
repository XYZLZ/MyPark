package main

import (
	"encoding/json"
	"net/http"
	"net/url"
	"strings"
	"testing"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/errcodes"
)

const placesPath = "/v1/admin/overflow-places"

func placeBody(name string, extra map[string]any) map[string]any {
	b := map[string]any{"name": name, "address": "Calle El Conde 55", "capacity": 20, "active": true, "reason": layoutReason}
	for k, v := range extra {
		b[k] = v
	}
	return b
}

func TestAdminOverflow_CRUD(t *testing.T) {
	e := newAdminLotEnv(t)
	a := e.layoutOK("POST", placesPath, placeBody("Parqueo Norte", map[string]any{"latitude": 18.4731, "longitude": -69.8826}), http.StatusCreated)
	if a["map_url"] != "https://www.google.com/maps/search/?api=1&query=18.4731%2C-69.8826" || a["maps_url"] != nil || a["retired_at"] != nil {
		t.Fatalf("coords place = %v", a)
	}
	link := "https://maps.app.goo.gl/abc123"
	b := e.layoutOK("POST", placesPath, placeBody("Parqueo Sur", map[string]any{"maps_url": link}), http.StatusCreated)
	if b["map_url"] != link || b["maps_url"] != link {
		t.Fatalf("link place = %v", b)
	}
	c := e.layoutOK("POST", placesPath, placeBody("Sin mapa", nil), http.StatusCreated)
	if !strings.HasPrefix(c["map_url"].(string), "https://www.google.com/maps/search/?api=1&query=Calle") {
		t.Fatalf("address place = %v", c)
	}
	if rows := e.layoutAudits("overflow_place.created"); len(rows) != 3 || rows[0].EntityType != "overflow_place" || rows[0].EntityID != a["id"] || rows[0].Reason != layoutReason {
		t.Fatalf("created audits = %v", rows)
	}

	// PATCH is a full replacement: the omitted coordinates clear.
	id := a["id"].(string)
	d := e.layoutOK("PATCH", placesPath+"/"+id, placeBody("Parqueo Norte", map[string]any{"active": false}), http.StatusOK)
	if d["active"] != false || d["latitude"] != nil || d["longitude"] != nil {
		t.Fatalf("patched = %v", d)
	}
	if rows := e.layoutAudits("overflow_place.updated"); len(rows) != 1 || rows[0].After["active"] != false {
		t.Fatalf("updated audits = %v", rows)
	}
	if rows := e.layoutAudits("overflow_place.updated"); rows[0].Before["active"] != true || rows[0].After["active"] != false {
		t.Fatalf("update before/after = %v / %v", rows[0].Before, rows[0].After)
	}
	// PATCH clears maps_url; an empty one is treated as omitted.
	e.layoutOK("PATCH", placesPath+"/"+id, placeBody("Parqueo Norte", map[string]any{"active": false, "maps_url": "HTTPS://WWW.GOOGLE.COM/maps/x"}), http.StatusOK)
	cleared := e.layoutOK("PATCH", placesPath+"/"+id, placeBody("Parqueo Norte", map[string]any{"active": false}), http.StatusOK)
	if cleared["maps_url"] != nil {
		t.Fatalf("maps_url not cleared: %v", cleared)
	}
	if empty := e.layoutOK("PATCH", placesPath+"/"+id, placeBody("Parqueo Norte", map[string]any{"active": false, "maps_url": "  "}), http.StatusOK); empty["maps_url"] != nil {
		t.Fatalf("empty maps_url kept: %v", empty)
	}
	// An edit that changes nothing writes no audit row.
	e.layoutOK("PATCH", placesPath+"/"+id, placeBody("Parqueo Norte", map[string]any{"active": false}), http.StatusOK)
	if rows := e.layoutAudits("overflow_place.updated"); len(rows) != 3 {
		t.Fatalf("no-op edit audited or edits missing: %v", rows)
	}

	r := e.layoutOK("POST", placesPath+"/"+id+"/retire", map[string]any{"reason": "Closed for good"}, http.StatusOK)
	if r["retired_at"] == nil {
		t.Fatalf("retired = %v", r)
	}
	if rows := e.layoutAudits("overflow_place.retired"); len(rows) != 1 || rows[0].Reason != "Closed for good" || rows[0].Before["retired"] != false || rows[0].After["retired"] != true {
		t.Fatalf("retired audits = %v", rows)
	}
	// The name is free again after the retire.
	e.layoutOK("POST", placesPath, placeBody("parqueo norte", nil), http.StatusCreated)

	_, live := e.layoutCall("GET", placesPath, nil)
	if got := len(live["data"].([]any)); got != 3 {
		t.Fatalf("live list = %d, want 3", got)
	}
	_, gone := e.layoutCall("GET", placesPath+"?state=retired", nil)
	rows := gone["data"].([]any)
	if len(rows) != 1 || rows[0].(map[string]any)["id"] != id {
		t.Fatalf("retired list = %v", rows)
	}

	// Paging: limit=1 walks the 3 live places in 3 pages, newest first.
	seen := map[string]bool{}
	path := placesPath + "?limit=1"
	pages := 0
	for {
		pages++
		if pages > 3 {
			t.Fatal("paging does not end")
		}
		status, body := e.layoutCall("GET", path, nil)
		if status != http.StatusOK {
			t.Fatalf("page = %d %v", status, body)
		}
		for _, p := range body["data"].([]any) {
			seen[p.(map[string]any)["id"].(string)] = true
		}
		next, _ := body["meta"].(map[string]any)["page"].(map[string]any)["next_cursor"].(string)
		if next == "" {
			break
		}
		path = placesPath + "?limit=1&cursor=" + url.QueryEscape(next)
	}
	if len(seen) != 3 || pages != 3 {
		t.Fatalf("paged %d places in %d pages, want 3 and 3", len(seen), pages)
	}
}

func TestAdminOverflow_Refusals(t *testing.T) {
	e := newAdminLotEnv(t)
	unprocessable := http.StatusUnprocessableEntity
	e.layoutRefused("POST", placesPath, placeBody("A", map[string]any{"latitude": 18.4}), unprocessable, errcodes.ValidationFailed)
	e.layoutRefused("POST", placesPath, placeBody("A", map[string]any{"longitude": -69.8}), unprocessable, errcodes.ValidationFailed)
	e.layoutRefused("POST", placesPath, placeBody("A", map[string]any{"capacity": 0}), unprocessable, errcodes.ValidationFailed)
	e.layoutRefused("POST", placesPath, placeBody("A", map[string]any{"latitude": 91, "longitude": 0}), unprocessable, errcodes.ValidationFailed)
	e.layoutRefused("POST", placesPath, placeBody("", nil), unprocessable, errcodes.ValidationFailed)
	e.layoutRefused("POST", placesPath, placeBody("A", map[string]any{"junk": 1}), unprocessable, errcodes.ValidationFailed)
	for _, field := range []string{"name", "address"} {
		for _, bad := range []string{"a\u0000b", "a\r\nb", "a\u2028b", "a\u2029b", "a\u202eb", "a\u2066b"} {
			e.layoutRefused("POST", placesPath, placeBody("A", map[string]any{field: bad}), unprocessable, errcodes.ValidationFailed)
		}
	}
	e.layoutRefused("POST", placesPath, placeBody("A", map[string]any{"maps_url": "https://goo.gl/abc"}), unprocessable, errcodes.ValidationFailed)
	e.layoutRefused("POST", placesPath, placeBody("A", map[string]any{"maps_url": "https://www.google.com/url?q=https://evil.example"}), unprocessable, errcodes.ValidationFailed)
	for _, bad := range []string{"ftp://maps.google.com/x", "http://www.google.com/maps", "https://evil.com/maps", "https://google.com.evil.com/"} {
		resp := e.layoutRefused("POST", placesPath, placeBody("A", map[string]any{"maps_url": bad}), unprocessable, errcodes.ValidationFailed)
		raw, _ := json.Marshal(resp)
		if !strings.Contains(string(raw), `"map_url"`) || !strings.Contains(string(raw), `"maps_url"`) {
			t.Errorf("%s: no maps_url/map_url rule in %s", bad, raw)
		}
	}
	e.layoutRefused("POST", placesPath, placeBody("A", map[string]any{"reason": "x"}), unprocessable, errcodes.AdminReasonRequired)
	e.layoutOK("POST", placesPath, placeBody("A", map[string]any{"maps_url": "https://www.google.com.do/maps/place/x"}), http.StatusCreated)

	e.layoutRefused("POST", placesPath, placeBody("a", nil), http.StatusConflict, errcodes.OverflowPlaceNameTaken)
	b := e.layoutOK("POST", placesPath, placeBody("B", nil), http.StatusCreated)
	bid := b["id"].(string)
	e.layoutRefused("PATCH", placesPath+"/"+bid, placeBody("a", nil), http.StatusConflict, errcodes.OverflowPlaceNameTaken)
	e.layoutRefused("PATCH", placesPath+"/"+bid, placeBody("B", map[string]any{"maps_url": "https://evil.com/"}), unprocessable, errcodes.ValidationFailed)

	e.layoutOK("POST", placesPath+"/"+bid+"/retire", map[string]any{"reason": layoutReason}, http.StatusOK)
	e.layoutRefused("PATCH", placesPath+"/"+bid, placeBody("B2", nil), http.StatusConflict, errcodes.OverflowPlaceRetired)
	e.layoutRefused("POST", placesPath+"/"+bid+"/retire", map[string]any{"reason": layoutReason}, http.StatusConflict, errcodes.OverflowPlaceRetired)

	missing := "00000000-0000-0000-0000-000000000000"
	e.layoutRefused("PATCH", placesPath+"/"+missing, placeBody("B", nil), http.StatusNotFound, errcodes.OverflowPlaceNotFound)
	e.layoutRefused("PATCH", placesPath+"/not-a-uuid", map[string]any{"junk": 1}, http.StatusNotFound, errcodes.OverflowPlaceNotFound)
	e.layoutRefused("POST", placesPath+"/"+missing+"/retire", map[string]any{"reason": layoutReason}, http.StatusNotFound, errcodes.OverflowPlaceNotFound)
	e.layoutRefused("GET", placesPath+"?state=nope", nil, unprocessable, errcodes.ValidationFailed)
	e.layoutRefused("GET", placesPath+"?cursor=zzz", nil, unprocessable, errcodes.ValidationFailed)

	if rec := e.serve(jsonReq("POST", placesPath, placeBody("D", nil)), e.driver.token); rec.Code != http.StatusForbidden {
		t.Errorf("driver create = %d, want 403", rec.Code)
	}
	if rec := e.serve(jsonReq("GET", placesPath, nil), e.driver.token); rec.Code != http.StatusForbidden {
		t.Errorf("driver list = %d, want 403", rec.Code)
	}
}
