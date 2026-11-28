package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"testing"
	"time"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/authz"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/errcodes"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/availability"
)

const layoutReason = "Layout test reason"

func (e *adminLotEnv) layoutCall(method, path string, body any) (int, map[string]any) {
	e.t.Helper()
	rec := e.serve(jsonReq(method, path, body), e.admin.token)
	return rec.Code, decodeBody(e.t, rec)
}

// layoutOK calls and requires status want.
func (e *adminLotEnv) layoutOK(method, path string, body any, want int) map[string]any {
	e.t.Helper()
	status, resp := e.layoutCall(method, path, body)
	if status != want {
		e.t.Fatalf("%s %s = %d %v, want %d", method, path, status, resp, want)
	}
	d, _ := resp["data"].(map[string]any)
	return d
}

// layoutRefused calls and requires the error status and code.
func (e *adminLotEnv) layoutRefused(method, path string, body any, status int, code errcodes.Code) map[string]any {
	e.t.Helper()
	got, resp := e.layoutCall(method, path, body)
	if got != status || errCode(resp) != string(code) {
		e.t.Fatalf("%s %s = %d %q (%v), want %d %q", method, path, got, errCode(resp), resp, status, code)
	}
	return resp
}

func (e *adminLotEnv) levelPublicID(code string) string {
	e.t.Helper()
	var id string
	if err := e.db.Super.QueryRow(e.t.Context(),
		`select public_id::text from lot_levels where lot_id = $1 and code = $2`, e.lotID, code).Scan(&id); err != nil {
		e.t.Fatalf("level %s: %v", code, err)
	}
	return id
}

func (e *adminLotEnv) blockPublicID(level, code string) string {
	e.t.Helper()
	var id string
	if err := e.db.Super.QueryRow(e.t.Context(),
		`select b.public_id::text from lot_blocks b join lot_levels l on l.id = b.level_id
		 where l.lot_id = $1 and l.code = $2 and b.code = $3`, e.lotID, level, code).Scan(&id); err != nil {
		e.t.Fatalf("block %s/%s: %v", level, code, err)
	}
	return id
}

func (e *adminLotEnv) newLevel(code string) map[string]any {
	e.t.Helper()
	return e.layoutOK("POST", "/v1/admin/levels", map[string]any{"code": code, "name": "Level " + code, "sort": 5, "reason": layoutReason}, http.StatusCreated)
}

func (e *adminLotEnv) newBlock(levelID, code string) map[string]any {
	e.t.Helper()
	return e.layoutOK("POST", "/v1/admin/blocks",
		map[string]any{"level_id": levelID, "code": code, "name": "Block " + code, "sort": 5, "reason": layoutReason}, http.StatusCreated)
}

type layoutAudit struct {
	EntityType, EntityID, Reason string
	Before, After                map[string]any
}

// layoutAudits returns the rows of action, oldest first.
func (e *adminLotEnv) layoutAudits(action string) []layoutAudit {
	e.t.Helper()
	rows, err := e.db.Super.Query(e.t.Context(),
		`select entity_type, entity_id, coalesce(reason, ''), coalesce(after::text, 'null'), coalesce(before::text, 'null') from audit_log where action = $1 order by id`, action)
	if err != nil {
		e.t.Fatal(err)
	}
	defer rows.Close()
	var out []layoutAudit
	for rows.Next() {
		var a layoutAudit
		var after, before string
		if err := rows.Scan(&a.EntityType, &a.EntityID, &a.Reason, &after, &before); err != nil {
			e.t.Fatal(err)
		}
		_ = json.Unmarshal([]byte(after), &a.After)
		_ = json.Unmarshal([]byte(before), &a.Before)
		out = append(out, a)
	}
	if err := rows.Err(); err != nil {
		e.t.Fatal(err)
	}
	return out
}

func blocksOf(level map[string]any) []map[string]any {
	raw, _ := level["blocks"].([]any)
	out := make([]map[string]any, len(raw))
	for i, b := range raw {
		out[i], _ = b.(map[string]any)
	}
	return out
}

func TestAdminLevels_List(t *testing.T) {
	e := newAdminLotEnv(t)
	status, body := e.layoutCall("GET", "/v1/admin/levels", nil)
	if status != http.StatusOK {
		t.Fatalf("status = %d %v", status, body)
	}
	levels, _ := body["data"].([]any)
	if len(levels) != 4 {
		t.Fatalf("%d levels, want 4", len(levels))
	}
	n1, _ := levels[0].(map[string]any)
	if n1["code"] != "N1" || n1["name"] != "Nivel 1" || n1["sort"] != 1.0 || n1["retired_at"] != nil || n1["live_spaces"] != 70.0 {
		t.Errorf("N1 = %v", n1)
	}
	blocks := blocksOf(n1)
	if len(blocks) != 2 {
		t.Fatalf("N1 has %d blocks, want 2", len(blocks))
	}
	a, b := blocks[0], blocks[1]
	if a["code"] != "A" || a["live_spaces"] != 35.0 || a["first_code"] != "E001" || a["last_code"] != "E035" || a["retired_at"] != nil {
		t.Errorf("N1/A = %v", a)
	}
	if b["code"] != "B" || b["first_code"] != "E036" || b["last_code"] != "E070" {
		t.Errorf("N1/B = %v", b)
	}
	// An empty block reports null first and last codes.
	n5 := e.newLevel("N5")
	e.newBlock(n5["id"].(string), "A")
	_, body = e.layoutCall("GET", "/v1/admin/levels", nil)
	levels, _ = body["data"].([]any)
	last, _ := levels[len(levels)-1].(map[string]any)
	empty := blocksOf(last)[0]
	if last["code"] != "N5" || empty["live_spaces"] != 0.0 || empty["first_code"] != nil || empty["last_code"] != nil {
		t.Errorf("empty N5/A = %v in %v", empty, last)
	}
	if rec := e.serve(jsonReq("GET", "/v1/admin/levels", nil), e.driver.token); rec.Code != http.StatusForbidden {
		t.Errorf("driver status = %d, want 403", rec.Code)
	}
	if rec := e.serve(jsonReq("GET", "/v1/admin/levels", nil), ""); rec.Code != http.StatusUnauthorized {
		t.Errorf("anonymous status = %d, want 401", rec.Code)
	}
}

func TestAdminLevels_CreateEditRetire(t *testing.T) {
	e := newAdminLotEnv(t)
	created := e.layoutOK("POST", "/v1/admin/levels",
		map[string]any{"code": "n5 ", "name": "Sótano", "sort": 0, "reason": layoutReason}, http.StatusCreated)
	if created["code"] != "N5" || created["name"] != "Sótano" || created["sort"] != 0.0 || created["live_spaces"] != 0.0 || created["retired_at"] != nil {
		t.Fatalf("created = %v", created)
	}
	if got := e.layoutAudits("level.created"); len(got) != 1 || got[0].EntityType != "level" || got[0].EntityID != "N5" || got[0].Reason != layoutReason {
		t.Fatalf("level.created audit = %+v", got)
	}
	id := created["id"].(string)
	e.newBlock(id, "A")
	e.newBlock(id, "B")

	edit := map[string]any{"name": "Sótano 2", "sort": 0, "reason": "Rename the basement"}
	if d := e.layoutOK("PATCH", "/v1/admin/levels/"+id, edit, http.StatusOK); d["name"] != "Sótano 2" || d["code"] != "N5" {
		t.Errorf("edited = %v", d)
	}
	if got := e.layoutAudits("level.updated"); len(got) != 1 || got[0].EntityID != "N5" || got[0].Reason != "Rename the basement" {
		t.Fatalf("level.updated audit = %+v", got)
	} else if got[0].Before["name"] != "Sótano" || got[0].Before["sort"] != 0.0 || got[0].After["name"] != "Sótano 2" || got[0].After["sort"] != 0.0 {
		t.Errorf("level.updated before/after = %v / %v", got[0].Before, got[0].After)
	}
	e.layoutOK("PATCH", "/v1/admin/levels/"+id, edit, http.StatusOK)
	if got := e.layoutAudits("level.updated"); len(got) != 1 {
		t.Errorf("a repeated edit wrote %d level.updated rows, want 1", len(got))
	}

	retired := e.layoutOK("POST", "/v1/admin/levels/"+id+"/retire", map[string]any{"reason": "Closed for works"}, http.StatusOK)
	if retired["retired_at"] == nil {
		t.Fatalf("retired = %v", retired)
	}
	blocks := blocksOf(retired)
	if len(blocks) != 2 || blocks[0]["retired_at"] == nil || blocks[1]["retired_at"] == nil {
		t.Errorf("retired blocks = %v, want A and B retired too", blocks)
	}
	got := e.layoutAudits("level.retired")
	if len(got) != 1 || got[0].EntityID != "N5" || got[0].Reason != "Closed for works" {
		t.Fatalf("level.retired audit = %+v", got)
	}
	if listed, _ := got[0].After["blocks"].([]any); len(listed) != 2 || listed[0] != "A" || listed[1] != "B" {
		t.Errorf("level.retired metadata blocks = %v, want [A B]", got[0].After["blocks"])
	}
	e.layoutRefused("PATCH", "/v1/admin/levels/"+id, edit, http.StatusConflict, errcodes.LevelRetired)
	e.layoutRefused("POST", "/v1/admin/levels/"+id+"/retire", map[string]any{"reason": layoutReason}, http.StatusConflict, errcodes.LevelRetired)
}

func TestAdminLevels_Refusals(t *testing.T) {
	e := newAdminLotEnv(t)
	body := func(code string) map[string]any {
		return map[string]any{"code": code, "name": "Extra", "sort": 1, "reason": layoutReason}
	}
	e.layoutRefused("POST", "/v1/admin/levels", body("N1"), http.StatusConflict, errcodes.LevelCodeTaken)
	e.layoutRefused("POST", "/v1/admin/levels", body("n1"), http.StatusConflict, errcodes.LevelCodeTaken)
	e.layoutRefused("POST", "/v1/admin/levels/"+e.levelPublicID("N1")+"/retire", map[string]any{"reason": layoutReason},
		http.StatusConflict, errcodes.LevelNotEmpty)
	if n := e.auditCount("level.retired"); n != 0 {
		t.Errorf("a refused retire wrote %d audit rows", n)
	}

	// A retired code stays taken.
	n5 := e.newLevel("N5")
	e.layoutOK("POST", "/v1/admin/levels/"+n5["id"].(string)+"/retire", map[string]any{"reason": layoutReason}, http.StatusOK)
	e.layoutRefused("POST", "/v1/admin/levels", body("N5"), http.StatusConflict, errcodes.LevelCodeTaken)

	// 4 seeded levels + 16 = 20 live: the 21st is refused with its bound.
	for i := range 16 {
		e.newLevel(fmt.Sprintf("L%02d", i))
	}
	resp := e.layoutRefused("POST", "/v1/admin/levels", body("L99"), http.StatusConflict, errcodes.LayoutLimitReached)
	if details := resp["error"].(map[string]any)["details"].(map[string]any); details["limit"] != 20.0 {
		t.Errorf("details = %v, want limit 20", details)
	}
	// Retiring one frees a slot.
	e.layoutOK("POST", "/v1/admin/levels/"+e.levelPublicID("L00")+"/retire", map[string]any{"reason": layoutReason}, http.StatusOK)
	e.newLevel("L99")

	status, resp := e.layoutCall("POST", "/v1/admin/levels", body("N_1"))
	fields, _ := resp["error"].(map[string]any)["details"].(map[string]any)["fields"].([]any)
	if status != http.StatusUnprocessableEntity || errCode(resp) != string(errcodes.ValidationFailed) || len(fields) != 1 ||
		fields[0].(map[string]any)["field"] != "code" || fields[0].(map[string]any)["rule"] != "pattern" {
		t.Errorf("bad code = %d %v", status, resp)
	}
	e.layoutRefused("POST", "/v1/admin/levels", map[string]any{"code": "Z1", "name": "Z", "sort": 1, "reason": ""},
		http.StatusUnprocessableEntity, errcodes.AdminReasonRequired)
	e.layoutRefused("POST", "/v1/admin/levels", map[string]any{"code": "Z1", "name": " ", "sort": 1, "reason": layoutReason},
		http.StatusUnprocessableEntity, errcodes.ValidationFailed)
	e.layoutRefused("POST", "/v1/admin/levels", map[string]any{"code": "Z1", "name": "Z", "sort": 1000, "reason": layoutReason},
		http.StatusUnprocessableEntity, errcodes.ValidationFailed)
	e.layoutRefused("POST", "/v1/admin/levels", map[string]any{"code": "Z1", "name": "Z", "reason": layoutReason},
		http.StatusUnprocessableEntity, errcodes.ValidationFailed)
	e.layoutRefused("PATCH", "/v1/admin/levels/00000000-0000-0000-0000-000000000000",
		map[string]any{"name": "Z", "sort": 1, "reason": layoutReason}, http.StatusNotFound, errcodes.LevelNotFound)
	e.layoutRefused("PATCH", "/v1/admin/levels/not-a-uuid",
		map[string]any{"name": "Z", "sort": 1, "reason": layoutReason}, http.StatusNotFound, errcodes.LevelNotFound)

	for _, c := range []struct{ method, path string }{
		{"POST", "/v1/admin/levels"}, {"PATCH", "/v1/admin/levels/" + e.levelPublicID("N1")},
		{"POST", "/v1/admin/levels/" + e.levelPublicID("N1") + "/retire"},
	} {
		if rec := e.serve(jsonReq(c.method, c.path, body("Z1")), e.driver.token); rec.Code != http.StatusForbidden {
			t.Errorf("driver %s %s = %d, want 403", c.method, c.path, rec.Code)
		}
	}
}

func TestAdminBlocks_CreateEditRetire(t *testing.T) {
	e := newAdminLotEnv(t)
	n1, n2 := e.levelPublicID("N1"), e.levelPublicID("N2")
	c := e.layoutOK("POST", "/v1/admin/blocks",
		map[string]any{"level_id": n1, "code": " c", "name": "Bloque C", "sort": 3, "reason": layoutReason}, http.StatusCreated)
	if c["code"] != "C" || c["name"] != "Bloque C" || c["live_spaces"] != 0.0 || c["first_code"] != nil {
		t.Fatalf("created = %v", c)
	}
	if got := e.layoutAudits("block.created"); len(got) != 1 || got[0].EntityType != "block" || got[0].EntityID != "N1:C" || got[0].Reason != layoutReason {
		t.Fatalf("block.created audit = %+v", got)
	}
	blockBody := func(level, code string) map[string]any {
		return map[string]any{"level_id": level, "code": code, "name": "B", "sort": 1, "reason": layoutReason}
	}
	e.layoutRefused("POST", "/v1/admin/blocks", blockBody(n1, "C"), http.StatusConflict, errcodes.BlockCodeTaken)
	e.newBlock(n2, "C")
	e.layoutRefused("POST", "/v1/admin/blocks", blockBody("00000000-0000-0000-0000-000000000000", "C"), http.StatusNotFound, errcodes.LevelNotFound)
	e.layoutRefused("POST", "/v1/admin/blocks", blockBody("nope", "C"), http.StatusUnprocessableEntity, errcodes.ValidationFailed)
	e.layoutRefused("POST", "/v1/admin/blocks", blockBody(n1, "C!"), http.StatusUnprocessableEntity, errcodes.ValidationFailed)

	// Under a retired level.
	n5 := e.newLevel("N5")
	e.layoutOK("POST", "/v1/admin/levels/"+n5["id"].(string)+"/retire", map[string]any{"reason": layoutReason}, http.StatusOK)
	e.layoutRefused("POST", "/v1/admin/blocks", blockBody(n5["id"].(string), "A"), http.StatusConflict, errcodes.LevelRetired)

	// Edit, then a repeat writes no second audit row.
	id := c["id"].(string)
	edit := map[string]any{"name": "Bloque C2", "sort": 4, "reason": "Rename block C"}
	if d := e.layoutOK("PATCH", "/v1/admin/blocks/"+id, edit, http.StatusOK); d["name"] != "Bloque C2" || d["sort"] != 4.0 || d["code"] != "C" {
		t.Errorf("edited = %v", d)
	}
	e.layoutOK("PATCH", "/v1/admin/blocks/"+id, edit, http.StatusOK)
	if got := e.layoutAudits("block.updated"); len(got) != 1 || got[0].EntityID != "N1:C" || got[0].Reason != "Rename block C" {
		t.Errorf("block.updated audit = %+v", got)
	} else if got[0].Before["name"] != "Bloque C" || got[0].After["name"] != "Bloque C2" || got[0].After["sort"] != 4.0 {
		t.Errorf("block.updated before/after = %v / %v", got[0].Before, got[0].After)
	}

	// A block with live spaces cannot retire; an empty one can, once.
	e.layoutRefused("POST", "/v1/admin/blocks/"+e.blockPublicID("N1", "A")+"/retire", map[string]any{"reason": layoutReason},
		http.StatusConflict, errcodes.BlockNotEmpty)
	if d := e.layoutOK("POST", "/v1/admin/blocks/"+id+"/retire", map[string]any{"reason": "Not needed"}, http.StatusOK); d["retired_at"] == nil {
		t.Errorf("retired = %v", d)
	}
	if got := e.layoutAudits("block.retired"); len(got) != 1 || got[0].EntityID != "N1:C" || got[0].Reason != "Not needed" {
		t.Errorf("block.retired audit = %+v", got)
	}
	e.layoutRefused("PATCH", "/v1/admin/blocks/"+id, edit, http.StatusConflict, errcodes.BlockRetired)
	e.layoutRefused("POST", "/v1/admin/blocks/"+id+"/retire", map[string]any{"reason": layoutReason}, http.StatusConflict, errcodes.BlockRetired)
	// The retired code stays taken.
	e.layoutRefused("POST", "/v1/admin/blocks", blockBody(n1, "C"), http.StatusConflict, errcodes.BlockCodeTaken)
	e.layoutRefused("PATCH", "/v1/admin/blocks/00000000-0000-0000-0000-000000000000", edit, http.StatusNotFound, errcodes.BlockNotFound)
	e.layoutRefused("POST", "/v1/admin/blocks/not-a-uuid/retire", map[string]any{"reason": layoutReason}, http.StatusNotFound, errcodes.BlockNotFound)

	// 20 live blocks per level: N2 has A, B, C; 17 more fill it.
	for i := range 17 {
		e.newBlock(n2, fmt.Sprintf("X%02d", i))
	}
	resp := e.layoutRefused("POST", "/v1/admin/blocks", blockBody(n2, "Y"), http.StatusConflict, errcodes.LayoutLimitReached)
	if details := resp["error"].(map[string]any)["details"].(map[string]any); details["limit"] != 20.0 {
		t.Errorf("details = %v, want limit 20", details)
	}
	if rec := e.serve(jsonReq("POST", "/v1/admin/blocks", blockBody(n1, "Q")), e.driver.token); rec.Code != http.StatusForbidden {
		t.Errorf("driver status = %d, want 403", rec.Code)
	}
}

// A level or block change reaches the admin stream as a full spaces frame.
func TestAdminLayout_NotifiesLayout(t *testing.T) {
	e := newAdminStreamEnv(t)
	admin := e.mint(userSpec{role: authz.RoleAdmin, status: "active"})
	_, frames, _ := e.openOK(admin.token)

	call := func(method, path string, body any) {
		t.Helper()
		if rec := e.serve(jsonReq(method, path, body), admin.token); rec.Code != http.StatusOK {
			t.Fatalf("%s %s = %d %s", method, path, rec.Code, rec.Body)
		}
	}
	blockID := (&adminLotEnv{lotEnv: e.lotEnv}).blockPublicID("N1", "A")
	call("PATCH", "/v1/admin/blocks/"+blockID, map[string]any{"name": "Bloque renombrado", "sort": 1, "reason": layoutReason})

	blockName := func(msg availability.SpacesMsg) string {
		for _, l := range msg.Layout.Levels {
			if l.Code != "N1" {
				continue
			}
			for _, b := range l.Blocks {
				if b.Code == "A" {
					return b.Name
				}
			}
		}
		return ""
	}
	waitFor := func(want string) {
		t.Helper()
		deadline := time.After(frameWait)
		for {
			select {
			case f := <-frames:
				var msg availability.SpacesMsg
				if f.Event != "spaces" || json.Unmarshal([]byte(f.Data), &msg) != nil || msg.Layout == nil {
					continue
				}
				if blockName(msg) == want {
					return
				}
			case <-deadline:
				t.Fatalf("no full spaces frame with block name %q within %v", want, frameWait)
			}
		}
	}
	waitFor("Bloque renombrado")

	// A repeat edit changes nothing; the next real rename still arrives.
	call("PATCH", "/v1/admin/blocks/"+blockID, map[string]any{"name": "Bloque renombrado", "sort": 1, "reason": layoutReason})
	call("PATCH", "/v1/admin/blocks/"+blockID, map[string]any{"name": "Otra vez", "sort": 1, "reason": layoutReason})
	waitFor("Otra vez")
}

// Each operation accepts only the fields openapi declares for it.
func TestAdminLayout_RejectsUndeclaredFields(t *testing.T) {
	e := newAdminLotEnv(t)
	n1, blockA := e.levelPublicID("N1"), e.blockPublicID("N1", "A")
	edit := func(extra string, v any) map[string]any {
		return map[string]any{"name": "Z", "sort": 1, "reason": layoutReason, extra: v}
	}
	e.layoutRefused("PATCH", "/v1/admin/levels/"+n1, edit("code", "ZZ"), http.StatusUnprocessableEntity, errcodes.ValidationFailed)
	e.layoutRefused("PATCH", "/v1/admin/blocks/"+blockA, edit("level_id", n1), http.StatusUnprocessableEntity, errcodes.ValidationFailed)
	e.layoutRefused("PATCH", "/v1/admin/blocks/"+blockA, edit("code", "ZZ"), http.StatusUnprocessableEntity, errcodes.ValidationFailed)
	e.layoutRefused("POST", "/v1/admin/levels", map[string]any{"code": "Z1", "name": "Z", "sort": 1, "reason": layoutReason, "level_id": n1},
		http.StatusUnprocessableEntity, errcodes.ValidationFailed)
	if n := e.auditCount("level.created") + e.auditCount("level.updated") + e.auditCount("block.updated"); n != 0 {
		t.Errorf("refused bodies wrote %d audit rows", n)
	}
	// A bad path id answers 404 before the body is read.
	e.layoutRefused("PATCH", "/v1/admin/levels/not-a-uuid", map[string]any{"junk": 1}, http.StatusNotFound, errcodes.LevelNotFound)
	e.layoutRefused("POST", "/v1/admin/blocks/not-a-uuid/retire", map[string]any{"junk": 1}, http.StatusNotFound, errcodes.BlockNotFound)
}

func TestAdminLevels_ListIsAnEnvelopeList(t *testing.T) {
	e := newAdminLotEnv(t)
	_, body := e.layoutCall("GET", "/v1/admin/levels", nil)
	meta, _ := body["meta"].(map[string]any)
	page, _ := meta["page"].(map[string]any)
	if page == nil || page["limit"] != 4.0 || page["next_cursor"] != nil {
		t.Errorf("meta = %v, want page.limit 4 and a null next_cursor", meta)
	}
}
