package monitoring

import (
	"errors"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/validation"
)

func fieldErr(t *testing.T, err error) validation.FieldError {
	t.Helper()
	var ve *validation.Error
	if !errors.As(err, &ve) || len(ve.Fields) != 1 {
		t.Fatalf("want one validation field error, got %v", err)
	}
	return ve.Fields[0]
}

func TestParseAlertFilter(t *testing.T) {
	ok, err := ParseAlertFilter(url.Values{})
	if err != nil {
		t.Fatal(err)
	}
	if ok.State != StateOpen || ok.Kind != "" || ok.Limit != 50 || ok.Cursor != "" {
		t.Errorf("defaults = %+v", ok)
	}
	if f, err := ParseAlertFilter(url.Values{"state": {"resolved"}, "kind": {"sensor_drift"}, "limit": {"100"}, "cursor": {"c"}}); err != nil ||
		f.State != StateResolved || f.Kind != "sensor_drift" || f.Limit != 100 || f.Cursor != "c" {
		t.Errorf("resolved filter = %+v, %v", f, err)
	}
	for _, c := range []struct {
		name        string
		q           url.Values
		field, rule string
	}{
		{"bad state", url.Values{"state": {"x"}}, "state", "oneof"},
		{"bad kind", url.Values{"kind": {"x"}}, "kind", "oneof"},
		{"limit over max", url.Values{"limit": {"101"}}, "limit", "max"},
		{"limit zero", url.Values{"limit": {"0"}}, "limit", "min"},
		{"limit text", url.Values{"limit": {"x"}}, "limit", "numeric"},
	} {
		t.Run(c.name, func(t *testing.T) {
			_, err := ParseAlertFilter(c.q)
			if f := fieldErr(t, err); f.Field != c.field || f.Rule != c.rule {
				t.Errorf("field = %+v, want %s/%s", f, c.field, c.rule)
			}
		})
	}
}

func TestParseAuditFilter(t *testing.T) {
	loc, err := time.LoadLocation("America/Santo_Domingo")
	if err != nil {
		t.Fatal(err)
	}
	id := uuid.New()
	long := make([]byte, 255)
	for i := range long {
		long[i] = 'a'
	}
	long[1] = '@'
	maxEmail := string(long[:254])

	ok := func(t *testing.T, q url.Values) AuditFilter {
		t.Helper()
		f, err := ParseAuditFilter(q, loc)
		if err != nil {
			t.Fatalf("ParseAuditFilter(%v): %v", q, err)
		}
		return f
	}
	bad := func(t *testing.T, q url.Values, field, rule string) {
		t.Helper()
		_, err := ParseAuditFilter(q, loc)
		if f := fieldErr(t, err); f.Field != field || f.Rule != rule {
			t.Errorf("%v: got %+v, want %s/%s", q, f, field, rule)
		}
	}

	if f := ok(t, url.Values{}); f.Limit != 50 || f.ActorID != nil || f.ActionPattern != "" || f.Start != nil || f.End != nil {
		t.Errorf("defaults = %+v", f)
	}
	if f := ok(t, url.Values{"actor": {id.String()}}); f.ActorID == nil || *f.ActorID != id || f.ActorEmail != "" {
		t.Errorf("actor uuid = %+v", f)
	}
	if f := ok(t, url.Values{"actor": {"a@b.do"}}); f.ActorEmail != "a@b.do" || f.ActorID != nil {
		t.Errorf("actor email = %+v", f)
	}
	ok(t, url.Values{"actor": {maxEmail}})
	bad(t, url.Values{"actor": {"abc"}}, "actor", "pattern")
	bad(t, url.Values{"actor": {string(long)}}, "actor", "pattern")

	if f := ok(t, url.Values{"action": {"reservation.cancelled_by_"}}); f.ActionPattern != `reservation.cancelled\_by\_%` {
		t.Errorf("action pattern = %q", f.ActionPattern)
	}
	if f := ok(t, url.Values{"action": {"alert"}}); f.ActionPattern != "alert%" {
		t.Errorf("bare prefix = %q", f.ActionPattern)
	}
	bad(t, url.Values{"action": {"Reservation"}}, "action", "pattern")
	bad(t, url.Values{"action": {"a.b.c"}}, "action", "pattern")
	ok(t, url.Values{"action": {strings.Repeat("a", 60)}})
	bad(t, url.Values{"action": {strings.Repeat("a", 61)}}, "action", "pattern")

	if f := ok(t, url.Values{"entity_type": {"lot_closure"}}); f.EntityType != "lot_closure" {
		t.Errorf("entity_type = %q", f.EntityType)
	}
	bad(t, url.Values{"entity_type": {"Lot"}}, "entity_type", "pattern")
	if f := ok(t, url.Values{"entity_id": {"MP-00000123"}}); f.EntityID != "MP-00000123" {
		t.Errorf("entity_id = %q", f.EntityID)
	}
	bad(t, url.Values{"entity_id": {"MP 123"}}, "entity_id", "pattern")

	f := ok(t, url.Values{"from": {"2026-11-23"}, "to": {"2026-11-23"}})
	if f.Start == nil || !f.Start.Equal(time.Date(2026, 11, 23, 4, 0, 0, 0, time.UTC)) ||
		f.End == nil || !f.End.Equal(time.Date(2026, 11, 24, 4, 0, 0, 0, time.UTC)) {
		t.Errorf("day bounds = %v .. %v", f.Start, f.End)
	}
	if f := ok(t, url.Values{"from": {"2026-11-23"}}); f.Start == nil || f.End != nil {
		t.Errorf("from only = %+v", f)
	}
	if f := ok(t, url.Values{"to": {"2026-11-23"}}); f.Start != nil || f.End == nil {
		t.Errorf("to only = %+v", f)
	}
	bad(t, url.Values{"from": {"2026-11-24"}, "to": {"2026-11-23"}}, "to", "after")
	bad(t, url.Values{"from": {"2026-13-01"}}, "from", "pattern")
	bad(t, url.Values{"limit": {"101"}}, "limit", "max")
}
