package main

import (
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/google/uuid"

	"github.com/XYZLZ/MyPark/apps/server/internal/devicefleet"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/authz"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/errcodes"
	"github.com/XYZLZ/MyPark/apps/server/internal/testsupport"
)

const deviceReason = "New sensor gateway"

type adminDeviceEnv struct {
	*deviceEnv
	admin, driver principal
}

func newAdminDeviceEnv(t *testing.T, mods ...func(*deps)) *adminDeviceEnv {
	t.Helper()
	e := &adminDeviceEnv{deviceEnv: newDeviceEnv(t, mods...)}
	e.admin = e.mint(userSpec{role: authz.RoleAdmin, status: "active"})
	e.driver = e.mint(userSpec{role: authz.RoleDriver, status: "active", legalOK: true})
	return e
}

func (e *adminDeviceEnv) call(method, path, token string, body any) (int, map[string]any, *httptest.ResponseRecorder) {
	e.t.Helper()
	rec := e.serve(jsonReq(method, path, body), token)
	return rec.Code, decodeBody(e.t, rec), rec
}

// create registers a device as the admin and returns the device and the secret shown.
func (e *adminDeviceEnv) create(kind, name string) (device map[string]any, secret string) {
	e.t.Helper()
	code, body, rec := e.call(http.MethodPost, "/v1/admin/devices", e.admin.token,
		map[string]any{"kind": kind, "name": name, "reason": deviceReason})
	if code != http.StatusCreated {
		e.t.Fatalf("create = %d %v", code, body)
	}
	if cc := rec.Header().Get("Cache-Control"); cc != "no-store" {
		e.t.Errorf("Cache-Control = %q, want no-store", cc)
	}
	data, _ := body["data"].(map[string]any)
	device, _ = data["device"].(map[string]any)
	secret, _ = data["secret"].(string)
	return device, secret
}

// signed sends a heartbeat signed with the base64url secret the admin was shown.
func (e *adminDeviceEnv) signed(id, shown string) *httptest.ResponseRecorder {
	e.t.Helper()
	raw, err := base64.RawURLEncoding.DecodeString(shown)
	if err != nil {
		e.t.Fatalf("secret %q is not base64url: %v", shown, err)
	}
	pub, err := uuid.Parse(id)
	if err != nil {
		e.t.Fatal(err)
	}
	d := testsupport.TestDevice{LotID: e.lotID, PublicID: pub, Kind: authz.DeviceSensorGateway, Secret: raw}
	return e.send(d, e.eventBody(uuid.New(), "heartbeat", map[string]any{}))
}

func jsonText(t *testing.T, v any) string {
	t.Helper()
	raw, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return string(raw)
}

func TestDevices_CreateThenSignedEventAccepted(t *testing.T) {
	e := newAdminDeviceEnv(t)
	dev, secret := e.create("sensor_gateway", "  sensors-2  ")
	if len(secret) != 43 {
		t.Fatalf("secret length = %d, want 43", len(secret))
	}
	id, _ := dev["id"].(string)
	if dev["name"] != "sensors-2" || dev["kind"] != "sensor_gateway" || dev["status"] != "active" || dev["fleet"] != false ||
		dev["last_seen_at"] != nil || dev["revoked_at"] != nil {
		t.Errorf("device = %v", dev)
	}
	row := testsupport.AssertAudited(t, e.db.Super, "device.created", id)
	if row.ActorKind != "admin" || row.Reason != deviceReason || row.After["device_id"] != id || row.After["kind"] != "sensor_gateway" {
		t.Errorf("audit = %+v", row)
	}
	if rec := e.signed(id, secret); rec.Code != http.StatusOK {
		t.Fatalf("signed event = %d %s, want 200", rec.Code, rec.Body)
	}

	code, body, _ := e.call(http.MethodGet, "/v1/admin/devices?kind=sensor_gateway&status=active", e.admin.token, nil)
	if code != http.StatusOK {
		t.Fatalf("list = %d %v", code, body)
	}
	rows := listData(t, body)
	if len(rows) != 1 {
		t.Fatalf("%d devices, want only the new one: %v", len(rows), rows)
	}
	first, _ := rows[0].(map[string]any)
	if first["id"] != id || first["fleet"] != false || first["last_seen_at"] == nil {
		t.Errorf("listed = %v, want the new device, not fleet, seen", first)
	}
	if _, has := first["secret"]; has || strings.Contains(jsonText(t, body), secret) {
		t.Error("a list shows a secret")
	}
}

func TestDevices_ListFleetPagesAndFilters(t *testing.T) {
	e := newAdminDeviceEnv(t)
	for _, d := range devicefleet.Devices() {
		if _, err := e.db.Super.Exec(t.Context(),
			`insert into devices (public_id, lot_id, kind, name, secret_ciphertext, secret_key_id) values ($1, $2, $3, $4, '\x00', 'k')`,
			d.PublicID, e.lotID, string(d.Kind), d.Name); err != nil {
			t.Fatal(err)
		}
	}
	e.create("pay_station", "paystation-2")
	code, body, _ := e.call(http.MethodGet, "/v1/admin/devices?limit=3", e.admin.token, nil)
	if code != http.StatusOK || len(listData(t, body)) != 3 {
		t.Fatalf("page 1 = %d %v", code, body)
	}
	meta, _ := body["meta"].(map[string]any)
	page, _ := meta["page"].(map[string]any)
	next, _ := page["next_cursor"].(string)
	if next == "" || page["limit"] != 3.0 {
		t.Fatalf("meta = %v, want a cursor and limit 3", meta)
	}
	seen := map[string]bool{}
	for _, r := range listData(t, body) {
		seen[r.(map[string]any)["id"].(string)] = true
	}
	code, body, _ = e.call(http.MethodGet, "/v1/admin/devices?limit=10&cursor="+next, e.admin.token, nil)
	if code != http.StatusOK || len(listData(t, body)) != 4 {
		t.Fatalf("page 2 = %d %v, want the other 4", code, body)
	}
	fleet := 0
	for _, r := range listData(t, body) {
		row := r.(map[string]any)
		if seen[row["id"].(string)] {
			t.Errorf("device %v is on both pages", row["id"])
		}
		if row["fleet"] == true {
			fleet++
		}
	}
	if fleet == 0 {
		t.Error("no fleet device is flagged fleet on page 2")
	}
	code, body, _ = e.call(http.MethodGet, "/v1/admin/devices?kind=pay_station", e.admin.token, nil)
	if code != http.StatusOK || len(listData(t, body)) != 2 {
		t.Errorf("kind filter = %d %v, want 2 pay stations", code, body)
	}
	for _, q := range []string{"kind=boat", "status=gone", "cursor=!!", "limit=0"} {
		if code, body, _ := e.call(http.MethodGet, "/v1/admin/devices?"+q, e.admin.token, nil); code != http.StatusUnprocessableEntity ||
			errCode(body) != string(errcodes.ValidationFailed) {
			t.Errorf("%s = %d %v, want 422 validation.failed", q, code, body)
		}
	}
}

func TestDevices_RotateInvalidatesOldSecret(t *testing.T) {
	e := newAdminDeviceEnv(t)
	dev, oldSecret := e.create("sensor_gateway", "sensors-2")
	id := dev["id"].(string)
	code, body, rec := e.call(http.MethodPost, "/v1/admin/devices/"+id+"/rotate-key", e.admin.token, map[string]any{"reason": "Key leaked"})
	if code != http.StatusOK {
		t.Fatalf("rotate = %d %v", code, body)
	}
	if cc := rec.Header().Get("Cache-Control"); cc != "no-store" {
		t.Errorf("Cache-Control = %q, want no-store", cc)
	}
	data, _ := body["data"].(map[string]any)
	newSecret, _ := data["secret"].(string)
	if len(newSecret) != 43 || newSecret == oldSecret {
		t.Fatalf("new secret %q must be 43 chars and differ from the old one", newSecret)
	}
	if rec := e.signed(id, oldSecret); rec.Code != http.StatusUnauthorized || errCode(decodeBody(t, rec)) != string(errcodes.DeviceUnauthenticated) {
		t.Errorf("old secret = %d %s, want 401 device.unauthenticated", rec.Code, rec.Body)
	}
	if rec := e.signed(id, newSecret); rec.Code != http.StatusOK {
		t.Errorf("new secret = %d %s, want 200", rec.Code, rec.Body)
	}
	row := testsupport.AssertAudited(t, e.db.Super, "device.key_rotated", id)
	if row.Reason != "Key leaked" || row.ActorKind != "admin" {
		t.Errorf("audit = %+v", row)
	}
}

func TestDevices_DisableRefusesEvents(t *testing.T) {
	e := newAdminDeviceEnv(t)
	dev, secret := e.create("sensor_gateway", "sensors-2")
	id := dev["id"].(string)
	path := "/v1/admin/devices/" + id + "/disable"
	code, body, _ := e.call(http.MethodPost, path, e.admin.token, map[string]any{"reason": "Retired"})
	data, _ := body["data"].(map[string]any)
	if code != http.StatusOK || data["status"] != "revoked" || data["revoked_at"] != "2026-11-20T12:00:00Z" {
		t.Fatalf("disable = %d %v", code, body)
	}
	if rec := e.signed(id, secret); rec.Code != http.StatusUnauthorized {
		t.Errorf("event after disable = %d %s, want 401", rec.Code, rec.Body)
	}
	row := testsupport.AssertAudited(t, e.db.Super, "device.disabled", id)
	if row.Before["status"] != "active" || row.After["status"] != "revoked" || row.Reason != "Retired" {
		t.Errorf("audit = %+v", row)
	}
	// Again: still 200 with the same state, and no second audit row (AssertAudited wants exactly one).
	code, body, _ = e.call(http.MethodPost, path, e.admin.token, map[string]any{"reason": "Retired again"})
	again, _ := body["data"].(map[string]any)
	if code != http.StatusOK || again["status"] != "revoked" || again["revoked_at"] != data["revoked_at"] {
		t.Errorf("second disable = %d %v", code, body)
	}
	testsupport.AssertAudited(t, e.db.Super, "device.disabled", id)
}

func TestDevices_Errors(t *testing.T) {
	e := newAdminDeviceEnv(t)
	fleet := devicefleet.ByKind(authz.DevicePodium)
	if _, err := e.db.Super.Exec(t.Context(),
		`insert into devices (public_id, lot_id, kind, name, secret_ciphertext, secret_key_id) values ($1, $2, 'podium', $3, '\x00', 'k')`,
		fleet.PublicID, e.lotID, fleet.Name); err != nil {
		t.Fatal(err)
	}
	dev, _ := e.create("sensor_gateway", "sensors-2")
	id := dev["id"].(string)
	revoked, _ := e.create("pay_station", "paystation-2")
	if code, body, _ := e.call(http.MethodPost, "/v1/admin/devices/"+revoked["id"].(string)+"/disable", e.admin.token,
		map[string]any{"reason": deviceReason}); code != http.StatusOK {
		t.Fatalf("disable = %d %v", code, body)
	}
	reason := map[string]any{"reason": deviceReason}
	create := func(m map[string]any) map[string]any {
		b := map[string]any{"kind": "podium", "name": "x", "reason": deviceReason}
		for k, v := range m {
			if v == nil {
				delete(b, k)
			} else {
				b[k] = v
			}
		}
		return b
	}
	for _, tc := range []struct {
		name, method, path, token string
		body                      any
		status                    int
		code                      string
	}{
		{"fleet rotate", "POST", "/v1/admin/devices/" + fleet.PublicID.String() + "/rotate-key", e.admin.token, reason, 409, "device.fleet_managed"},
		{"revoked rotate", "POST", "/v1/admin/devices/" + revoked["id"].(string) + "/rotate-key", e.admin.token, reason, 409, "device.revoked"},
		{"duplicate name", "POST", "/v1/admin/devices", e.admin.token, create(map[string]any{"name": "sensors-2"}), 409, "device.name_taken"},
		{"duplicate trimmed name", "POST", "/v1/admin/devices", e.admin.token, create(map[string]any{"name": " sensors-2 "}), 409, "device.name_taken"},
		{"bad kind", "POST", "/v1/admin/devices", e.admin.token, create(map[string]any{"kind": "boat"}), 422, "validation.failed"},
		{"empty name", "POST", "/v1/admin/devices", e.admin.token, create(map[string]any{"name": "   "}), 422, "validation.failed"},
		{"long name", "POST", "/v1/admin/devices", e.admin.token, create(map[string]any{"name": strings.Repeat("n", 61)}), 422, "validation.failed"},
		{"missing kind", "POST", "/v1/admin/devices", e.admin.token, create(map[string]any{"kind": nil}), 422, "validation.failed"},
		{"no reason create", "POST", "/v1/admin/devices", e.admin.token, create(map[string]any{"reason": nil}), 422, "admin.reason_required"},
		{"no reason rotate", "POST", "/v1/admin/devices/" + id + "/rotate-key", e.admin.token, map[string]any{}, 422, "admin.reason_required"},
		{"short reason disable", "POST", "/v1/admin/devices/" + id + "/disable", e.admin.token, map[string]any{"reason": " a "}, 422, "admin.reason_required"},
		{"unknown id", "POST", "/v1/admin/devices/" + uuid.NewString() + "/rotate-key", e.admin.token, reason, 404, "device.not_found"},
		{"garbage id", "POST", "/v1/admin/devices/not-a-uuid/rotate-key", e.admin.token, reason, 404, "device.not_found"},
		{"unknown id disable", "POST", "/v1/admin/devices/" + uuid.NewString() + "/disable", e.admin.token, reason, 404, "device.not_found"},
		{"driver list", "GET", "/v1/admin/devices", e.driver.token, nil, 403, "auth.forbidden"},
		{"driver create", "POST", "/v1/admin/devices", e.driver.token, create(nil), 403, "auth.forbidden"},
		{"driver rotate", "POST", "/v1/admin/devices/" + id + "/rotate-key", e.driver.token, reason, 403, "auth.forbidden"},
		{"driver disable", "POST", "/v1/admin/devices/" + id + "/disable", e.driver.token, reason, 403, "auth.forbidden"},
	} {
		code, body, rec := e.call(tc.method, tc.path, tc.token, tc.body)
		if code != tc.status || errCode(body) != tc.code {
			t.Errorf("%s: got %d %s, want %d %s (%s)", tc.name, code, errCode(body), tc.status, tc.code, rec.Body)
		}
	}
	// The unknown and the garbage id answer alike, apart from the request id.
	_, a, _ := e.call("POST", "/v1/admin/devices/"+uuid.NewString()+"/disable", e.admin.token, reason)
	_, b, _ := e.call("POST", "/v1/admin/devices/not-a-uuid/disable", e.admin.token, reason)
	delete(a, "meta")
	delete(b, "meta")
	if jsonText(t, a) != jsonText(t, b) {
		t.Errorf("unknown %v and garbage %v ids differ", a, b)
	}
	// A refused rotate leaves the fleet device's stored secret and the audit trail alone.
	var ct []byte
	if err := e.db.Super.QueryRow(t.Context(), `select secret_ciphertext from devices where public_id = $1`, fleet.PublicID).Scan(&ct); err != nil || string(ct) != "\x00" {
		t.Errorf("fleet secret changed: %v %v", ct, err)
	}
	if n := e.count(`select count(*) from audit_log where action = 'device.key_rotated'`); n != 0 {
		t.Errorf("%d key_rotated audit rows after only refused rotations", n)
	}
	if n := e.count(`select count(*) from devices where name = 'sensors-2'`); n != 1 {
		t.Errorf("%d devices named sensors-2, want 1", n)
	}
}

func TestDevices_AuditHasNoSecret(t *testing.T) {
	e := newAdminDeviceEnv(t)
	dev, created := e.create("sensor_gateway", "sensors-2")
	id := dev["id"].(string)
	code, body, _ := e.call(http.MethodPost, "/v1/admin/devices/"+id+"/rotate-key", e.admin.token, map[string]any{"reason": deviceReason})
	if code != http.StatusOK {
		t.Fatalf("rotate = %d %v", code, body)
	}
	rotated, _ := body["data"].(map[string]any)["secret"].(string)
	var audit string
	if err := e.db.Super.QueryRow(t.Context(),
		"select coalesce(jsonb_agg(to_jsonb(a)), '[]'::jsonb)::text from audit_log a where action like 'device.%'").Scan(&audit); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(audit, "device.created") || !strings.Contains(audit, "device.key_rotated") {
		t.Fatalf("audit = %s, want both rows", audit)
	}
	for label, s := range map[string]string{"created secret": created, "rotated secret": rotated} {
		raw, _ := base64.RawURLEncoding.DecodeString(s)
		for _, form := range []string{s, base64.StdEncoding.EncodeToString(raw), hex.EncodeToString(raw)} {
			if strings.Contains(strings.ToLower(audit), strings.ToLower(form)) {
				t.Errorf("the %s is in the audit log as %q", label, form)
			}
		}
	}
	// The stored secret is sealed, not the plain bytes.
	var ct []byte
	if err := e.db.Super.QueryRow(t.Context(), `select secret_ciphertext from devices where public_id = $1`, id).Scan(&ct); err != nil {
		t.Fatal(err)
	}
	raw, _ := base64.RawURLEncoding.DecodeString(rotated)
	if strings.Contains(string(ct), string(raw)) || len(ct) <= len(raw) {
		t.Error("the stored secret is not sealed")
	}
}
