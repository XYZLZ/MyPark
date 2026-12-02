package main

import (
	"net/http"
	"net/url"
	"strings"
	"testing"
	"time"
)

const historyPath = "/v1/admin/desk/history"

func (a passAdmin) history(query string) (int, map[string]any) {
	a.e.t.Helper()
	return a.do(http.MethodGet, historyPath+query, nil)
}

func entryIDs(body map[string]any) []string { return ids(body) }

// A ticket and two passes come back in one list, newest first, with the
// issuing admin's name and the ticket's delivery read from its audit row.
func TestDeskHistory_MergesTicketsAndPasses(t *testing.T) {
	e := newDeviceEnv(t)
	a := newPassAdmin(e)
	place := a.place("Parqueo Norte", 5, nil)
	placeID := place["id"].(string)
	now := e.clk.Now()

	pass1 := a.seed(placeID, "issued", now.Add(-3*time.Hour), now.Add(8*time.Hour))
	code, tBody := a.admit(deskBody(map[string]any{"delivery": "email", "email": "walkin@example.com"}))
	if code != http.StatusCreated {
		t.Fatalf("admit = %d %v", code, tBody)
	}
	ticketID := field(tBody, "data.stay.id").(string)
	pass2 := a.seed(placeID, "void", now.Add(time.Hour), now.Add(8*time.Hour))

	code, body := a.history("")
	if code != http.StatusOK {
		t.Fatalf("history = %d %v, want 200", code, body)
	}
	got := entryIDs(body)
	want := []string{pass2, ticketID, pass1}
	if strings.Join(got, ",") != strings.Join(want, ",") {
		t.Fatalf("ids = %v, want %v (newest first)", got, want)
	}
	rows := body["data"].([]any)
	tk := rows[1].(map[string]any)
	if tk["kind"] != "ticket" || tk["delivery"] != "email" || tk["status"] != "active" || tk["place"] != nil ||
		tk["plate_display"] != "a-123456" {
		t.Errorf("ticket entry = %v, want an active email ticket with no place", tk)
	}
	if by := tk["issued_by"].(map[string]any); by["id"] == nil || by["id"] == "" {
		t.Errorf("ticket issued_by = %v, want the admin ref", by)
	}
	ps := rows[0].(map[string]any)
	pl, _ := ps["place"].(map[string]any)
	if ps["kind"] != "pass" || ps["status"] != "void" || ps["delivery"] != "print" || pl["id"] != placeID || pl["name"] != "Parqueo Norte" {
		t.Errorf("pass entry = %v, want a void print pass at Parqueo Norte", ps)
	}
	raw := rows[0]
	for _, banned := range []string{"code", "code_hash", "email", "ticket_code"} {
		if _, ok := raw.(map[string]any)[banned]; ok {
			t.Errorf("entry carries %q", banned)
		}
		if _, ok := tk[banned]; ok {
			t.Errorf("ticket entry carries %q", banned)
		}
	}

	code, body = a.history("?kind=pass")
	if got := entryIDs(body); code != http.StatusOK || strings.Join(got, ",") != pass2+","+pass1 {
		t.Errorf("kind=pass = %d %v, want the two passes", code, got)
	}
	code, body = a.history("?kind=ticket")
	if got := entryIDs(body); code != http.StatusOK || strings.Join(got, ",") != ticketID {
		t.Errorf("kind=ticket = %d %v, want the ticket", code, got)
	}
	if code, body = a.history("?kind=other"); code != http.StatusUnprocessableEntity {
		t.Errorf("kind=other = %d %v, want 422", code, body)
	}
	if code, body = a.history("?cursor=nope"); code != http.StatusUnprocessableEntity {
		t.Errorf("cursor=nope = %d %v, want 422", code, body)
	}
	if code, body = a.history("?limit=0"); code != http.StatusUnprocessableEntity {
		t.Errorf("limit=0 = %d %v, want 422", code, body)
	}
}

// Rows with the very same instant page stably: no row is skipped or repeated
// across the two sources, whatever the page size.
func TestDeskHistory_Paging(t *testing.T) {
	e := newDeviceEnv(t)
	a := newPassAdmin(e)
	placeID := a.place("Parqueo Norte", 10, nil)["id"].(string)
	now := e.clk.Now()

	var all []string
	for range 3 {
		all = append(all, a.seed(placeID, "issued", now, now.Add(8*time.Hour)))
	}
	for range 2 {
		code, b := a.admit(deskBody(nil))
		if code != http.StatusCreated {
			t.Fatalf("admit = %d %v", code, b)
		}
		all = append(all, field(b, "data.stay.id").(string))
	}
	// Every row shares one instant, so the id alone orders them.
	if _, err := e.db.Super.Exec(t.Context(), `update stays set accepted_at = $1 where issued_channel = 'desk'`, now); err != nil {
		t.Fatal(err)
	}

	_, full := a.history("")
	want := entryIDs(full)
	if len(want) != len(all) {
		t.Fatalf("full list = %v, want %d rows", want, len(all))
	}
	for i := 1; i < len(want); i++ {
		if want[i-1] <= want[i] {
			t.Fatalf("ids %v are not descending", want)
		}
	}

	for _, size := range []int{1, 2, 3} {
		var got []string
		cursor := ""
		for range 10 {
			q := "?limit=" + url.QueryEscape(string(rune('0'+size)))
			if cursor != "" {
				q += "&cursor=" + url.QueryEscape(cursor)
			}
			code, body := a.history(q)
			if code != http.StatusOK {
				t.Fatalf("page %s = %d %v", q, code, body)
			}
			got = append(got, entryIDs(body)...)
			next, _ := field(body, "meta.page.next_cursor").(string)
			if next == "" {
				break
			}
			cursor = next
		}
		if strings.Join(got, ",") != strings.Join(want, ",") {
			t.Errorf("limit %d paged %v, want %v", size, got, want)
		}
	}
}
