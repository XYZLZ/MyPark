package main

import (
	"net/http"
	"reflect"
	"testing"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/authz"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/errcodes"
	"github.com/XYZLZ/MyPark/apps/server/internal/testsupport"
)

// adminLotEnv is the production handler over the seeded pilot lot, with an
// admin and a driver signed in.
type adminLotEnv struct {
	*lotEnv
	admin, driver principal
}

func newAdminLotEnv(t *testing.T) *adminLotEnv {
	t.Helper()
	e := &adminLotEnv{lotEnv: newLotEnv(t)}
	e.admin = e.mint(userSpec{role: authz.RoleAdmin, status: "active"})
	e.driver = e.mint(userSpec{role: authz.RoleDriver, status: "active", legalOK: true})
	return e
}

func (e *adminLotEnv) send(method, token string, body any) (int, map[string]any) {
	e.t.Helper()
	rec := e.serve(jsonReq(method, "/v1/admin/lot", body), token)
	return rec.Code, decodeBody(e.t, rec)
}

// weeklyBody is a valid weekly schedule: 08:00-18:00 Monday to Saturday, Sunday closed.
func weeklyBody() map[string]any {
	w := map[string]any{"sun": map[string]any{"closed": true}}
	for _, d := range []string{"mon", "tue", "wed", "thu", "fri", "sat"} {
		w[d] = map[string]any{"open": "08:00", "close": "18:00"}
	}
	return w
}

// updateBody is a valid PATCH body; mutate adjusts it.
func updateBody(mutate func(map[string]any)) map[string]any {
	b := map[string]any{
		"name":          "Parqueo Banreservas Zona Colonial",
		"address":       "Calle Arzobispo Meriño No. 386, Zona Colonial, Santo Domingo",
		"latitude":      nil,
		"longitude":     nil,
		"opening_hours": map[string]any{"always_open": true},
		"reason":        "Updated the published hours",
	}
	if mutate != nil {
		mutate(b)
	}
	return b
}

func TestAdminLot_Get(t *testing.T) {
	e := newAdminLotEnv(t)
	code, body := e.send(http.MethodGet, e.admin.token, nil)
	if code != http.StatusOK {
		t.Fatalf("status = %d %v", code, body)
	}
	want := map[string]any{
		"id": e.publicID, "name": "Parqueo Banreservas Zona Colonial",
		"address":  "Calle Arzobispo Meriño No. 386, Zona Colonial, Santo Domingo",
		"latitude": nil, "longitude": nil,
		"timezone": "America/Santo_Domingo", "capacity": 280.0, "status": "open",
		"opening_hours":  map[string]any{"always_open": true},
		"active_closure": nil, "next_closure": nil,
	}
	if got := body["data"]; !reflect.DeepEqual(got, want) {
		t.Errorf("data = %v\nwant   %v", got, want)
	}
}

func TestAdminLot_Update(t *testing.T) {
	e := newAdminLotEnv(t)
	hours := map[string]any{"always_open": false, "weekly": weeklyBody()}
	code, body := e.send(http.MethodPatch, e.admin.token, updateBody(func(b map[string]any) {
		b["opening_hours"] = hours
		b["reason"] = "  Publish the weekly schedule  "
	}))
	if code != http.StatusOK {
		t.Fatalf("status = %d %v", code, body)
	}
	data, _ := body["data"].(map[string]any)
	if !reflect.DeepEqual(data["opening_hours"], hours) {
		t.Errorf("opening_hours = %v, want %v", data["opening_hours"], hours)
	}

	// The public lot shows the schedule too.
	if got := e.data("/v1/lots/" + e.publicID)["opening_hours"]; !reflect.DeepEqual(got, hours) {
		t.Errorf("public opening_hours = %v, want %v", got, hours)
	}

	row := testsupport.AssertAudited(t, e.db.Super, "lot.updated", e.publicID)
	if row.ActorKind != "admin" || row.Reason != "Publish the weekly schedule" {
		t.Errorf("audit = %+v", row)
	}
	want := map[string]any{"changed": []any{"opening_hours"}}
	if !reflect.DeepEqual(row.After, want) || !reflect.DeepEqual(row.Before, want) {
		t.Errorf("audit before/after = %v / %v, want %v", row.Before, row.After, want)
	}

	// Back to always open: the public lot drops weekly again.
	code, body = e.send(http.MethodPatch, e.admin.token, updateBody(nil))
	if code != http.StatusOK {
		t.Fatalf("status = %d %v", code, body)
	}
	if got := e.data("/v1/lots/" + e.publicID)["opening_hours"]; !reflect.DeepEqual(got, map[string]any{"always_open": true}) {
		t.Errorf("public opening_hours = %v, want always_open only", got)
	}
}

func TestAdminLot_UpdateDetails(t *testing.T) {
	e := newAdminLotEnv(t)
	code, body := e.send(http.MethodPatch, e.admin.token, updateBody(func(b map[string]any) {
		b["name"] = "  Nuevo nombre "
		b["latitude"] = 18.4735
		b["longitude"] = -69.8849
	}))
	if code != http.StatusOK {
		t.Fatalf("status = %d %v", code, body)
	}
	data, _ := body["data"].(map[string]any)
	if data["name"] != "Nuevo nombre" || data["latitude"] != 18.4735 || data["longitude"] != -69.8849 {
		t.Errorf("data = %v", data)
	}
	row := testsupport.AssertAudited(t, e.db.Super, "lot.updated", e.publicID)
	if want := []any{"name", "latitude", "longitude"}; !reflect.DeepEqual(row.After["changed"], want) {
		t.Errorf("changed = %v, want %v", row.After["changed"], want)
	}
}

// An unchanged form is still an explicit staff action: it writes its audit row.
func TestAdminLot_UpdateUnchangedStillAudited(t *testing.T) {
	e := newAdminLotEnv(t)
	if code, body := e.send(http.MethodPatch, e.admin.token, updateBody(nil)); code != http.StatusOK {
		t.Fatalf("status = %d %v", code, body)
	}
	row := testsupport.AssertAudited(t, e.db.Super, "lot.updated", e.publicID)
	if got, ok := row.After["changed"].([]any); !ok || len(got) != 0 {
		t.Errorf("changed = %#v, want an empty list", row.After["changed"])
	}
}

func TestAdminLot_UpdateErrors(t *testing.T) {
	e := newAdminLotEnv(t)
	tests := []struct {
		name   string
		token  string
		body   any
		status int
		code   errcodes.Code
		field  string // "field:rule" expected in details.fields
	}{
		{"missing reason", e.admin.token, updateBody(func(b map[string]any) { delete(b, "reason") }),
			http.StatusUnprocessableEntity, errcodes.AdminReasonRequired, ""},
		{"short reason", e.admin.token, updateBody(func(b map[string]any) { b["reason"] = " ab " }),
			http.StatusUnprocessableEntity, errcodes.AdminReasonRequired, ""},
		{"latitude 91", e.admin.token, updateBody(func(b map[string]any) { b["latitude"] = 91.0 }),
			http.StatusUnprocessableEntity, errcodes.ValidationFailed, "latitude:max"},
		{"missing latitude", e.admin.token, updateBody(func(b map[string]any) { delete(b, "latitude") }),
			http.StatusUnprocessableEntity, errcodes.ValidationFailed, "latitude:required"},
		{"blank name", e.admin.token, updateBody(func(b map[string]any) { b["name"] = "   " }),
			http.StatusUnprocessableEntity, errcodes.ValidationFailed, "name:min"},
		{"unknown field", e.admin.token, updateBody(func(b map[string]any) { b["capacity"] = 5 }),
			http.StatusUnprocessableEntity, errcodes.ValidationFailed, "capacity:unknown_field"},
		{"unknown hours field", e.admin.token, updateBody(func(b map[string]any) {
			b["opening_hours"] = map[string]any{"always_open": true, "x": 1}
		}), http.StatusUnprocessableEntity, errcodes.ValidationFailed, "opening_hours.x:unknown_field"},
		{"weekly missing", e.admin.token, updateBody(func(b map[string]any) {
			b["opening_hours"] = map[string]any{"always_open": false}
		}), http.StatusUnprocessableEntity, errcodes.ValidationFailed, "opening_hours.weekly:required"},
		{"bad time", e.admin.token, updateBody(func(b map[string]any) {
			w := weeklyBody()
			w["mon"] = map[string]any{"open": "7:00", "close": "18:00"}
			b["opening_hours"] = map[string]any{"always_open": false, "weekly": w}
		}), http.StatusUnprocessableEntity, errcodes.ValidationFailed, "opening_hours.weekly.mon.open:pattern"},
		{"driver", e.driver.token, updateBody(nil), http.StatusForbidden, errcodes.AuthForbidden, ""},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			code, body := e.send(http.MethodPatch, tt.token, tt.body)
			if code != tt.status || errCode(body) != string(tt.code) {
				t.Fatalf("got %d %q (%v), want %d %q", code, errCode(body), body, tt.status, tt.code)
			}
			if tt.field != "" && !hasFieldError(body, tt.field) {
				t.Errorf("details.fields %v lacks %s", body["error"], tt.field)
			}
		})
	}
	var n int
	if err := e.db.Super.QueryRow(t.Context(), `select count(*) from audit_log where action = 'lot.updated'`).Scan(&n); err != nil {
		t.Fatal(err)
	}
	if n != 0 {
		t.Errorf("%d lot.updated rows after rejected requests, want 0", n)
	}
}

func TestAdminLot_DriverCannotRead(t *testing.T) {
	e := newAdminLotEnv(t)
	code, body := e.send(http.MethodGet, e.driver.token, nil)
	if code != http.StatusForbidden || errCode(body) != string(errcodes.AuthForbidden) {
		t.Errorf("got %d %v, want 403 auth.forbidden", code, body)
	}
}

// hasFieldError reports whether error.details.fields holds "field:rule".
func hasFieldError(body map[string]any, want string) bool {
	e, _ := body["error"].(map[string]any)
	d, _ := e["details"].(map[string]any)
	fields, _ := d["fields"].([]any)
	for _, f := range fields {
		m, _ := f.(map[string]any)
		if m["field"].(string)+":"+m["rule"].(string) == want {
			return true
		}
	}
	return false
}
