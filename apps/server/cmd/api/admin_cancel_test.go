package main

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"reflect"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/authz"
	"github.com/XYZLZ/MyPark/apps/server/internal/testsupport"
)

const adminCancelReason = "Cliente llamó para cancelar"

// adminCancel posts the admin cancel of id with body through the env's handler.
func (c adminRsvCalls) cancel(id string, body any) (int, map[string]any) {
	c.e.t.Helper()
	rec := c.e.serve(jsonReq(http.MethodPost, "/v1/admin/reservations/"+id+"/cancel", body), c.admin.token)
	return rec.Code, decodeBody(c.e.t, rec)
}

func cancelBody(refund string) map[string]any {
	return map[string]any{"reason": adminCancelReason, "refund": refund}
}

// cancelEmail reads the reservation_cancelled outbox payload of id; ok is
// false when there is none.
func (e *feeEnv) cancelEmail(id string) (payload map[string]any, ok bool) {
	e.t.Helper()
	err := e.db.App.QueryRow(e.t.Context(),
		`select payload from outbox_messages where dedupe_key = $1`, "reservation_cancelled:"+id).Scan(&payload)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, false
	}
	if err != nil {
		e.t.Fatalf("outbox row: %v", err)
	}
	return payload, true
}

// auditCount counts the audit rows of action about id.
func (e *feeEnv) auditCount(action, id string) int {
	e.t.Helper()
	var n int
	if err := e.db.Super.QueryRow(e.t.Context(),
		`select count(*) from audit_log where action = $1 and entity_id = $2`, action, id).Scan(&n); err != nil {
		e.t.Fatal(err)
	}
	return n
}

func TestAdminCancel_RuleMatrix(t *testing.T) {
	atArrival := time.Date(2026, 12, 1, 15, 5, 0, 0, time.UTC) // arrival_at of arrival1502 after normalization
	for _, tc := range []struct {
		name, refund, reason string
		after                bool // cancel at arrival_at instead of before it
		refunded             bool
	}{
		{name: "full before arrival", refund: "full", reason: "cancelled_before_arrival", refunded: true},
		{name: "none after arrival", refund: "none", reason: "none_after_arrival", after: true},
		{name: "full after arrival", refund: "full", reason: "admin_override", after: true, refunded: true},
		{name: "none before arrival", refund: "none", reason: "admin_override"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			e := newFeeEnv(t)
			id, _ := e.paid(arrival1502)
			if tc.after {
				e.clk.Set(atArrival)
			}
			c := newAdminRsvCalls(e) // minted after the clock move, so the token is live

			code, body := c.cancel(id, cancelBody(tc.refund))
			if code != http.StatusOK {
				t.Fatalf("cancel = %d %v, want 200", code, body)
			}
			for path, want := range map[string]any{
				"data.id": id, "data.status": "cancelled", "data.cancelled_by": "admin", "data.refund_reason": tc.reason,
			} {
				if got := field(body, path); got != want {
					t.Errorf("%s = %v, want %v", path, got, want)
				}
			}
			refunds, _ := field(body, "data.refunds").([]any)
			timeline, _ := field(body, "data.timeline").([]any)
			if len(timeline) == 0 {
				t.Error("the answer has no timeline")
			}

			var refundID string
			wantRefunds := 0
			if tc.refunded {
				wantRefunds = 1
				if err := e.db.App.QueryRow(t.Context(),
					`select public_id::text from refunds where status = 'pending' and amount_cents = 15000 and reason = $1`,
					tc.reason).Scan(&refundID); err != nil {
					t.Fatalf("want one pending full refund with reason %s: %v", tc.reason, err)
				}
			}
			if n := e.count(`select count(*) from refunds`); n != wantRefunds {
				t.Errorf("refund rows = %d, want %d", n, wantRefunds)
			}
			if len(refunds) != wantRefunds {
				t.Errorf("data.refunds = %v, want %d", refunds, wantRefunds)
			} else if tc.refunded {
				r, _ := refunds[0].(map[string]any)
				if r["id"] != refundID || r["reason"] != tc.reason || r["status"] != "pending" {
					t.Errorf("data.refunds[0] = %v, want %s %s pending", r, refundID, tc.reason)
				}
			}

			wantStatus := "none"
			if tc.refunded {
				wantStatus = "pending"
			}
			email, ok := e.cancelEmail(id)
			if !ok {
				t.Fatal("no reservation_cancelled email")
			}
			if email["cancelled_by"] != "admin" || email["refund_status"] != wantStatus || email["refund_reason"] != tc.reason {
				t.Errorf("email payload = %v, want admin %s %s", email, wantStatus, tc.reason)
			}

			row := testsupport.AssertAudited(t, e.db.Super, "reservation.cancelled_by_admin", id)
			wantAfter := map[string]any{"status": "cancelled", "refund": tc.refund, "refund_reason": tc.reason}
			if tc.refunded {
				wantAfter["refund_id"] = refundID
			}
			if row.ActorKind != "admin" || row.ActorUserID == nil || *row.ActorUserID != c.admin.userID ||
				row.Reason != adminCancelReason ||
				!reflect.DeepEqual(row.Before, map[string]any{"status": "confirmed"}) || !reflect.DeepEqual(row.After, wantAfter) {
				t.Errorf("audit = %+v, want before confirmed, after %v", row, wantAfter)
			}
			if n := e.auditCount("reservation.viewed", id); n != 0 {
				t.Errorf("reservation.viewed rows = %d, want none (F13)", n)
			}
			if n := e.held(); n != 0 {
				t.Errorf("slots still held: %d rows", n)
			}
			testsupport.AssertSlotInvariant(t, e.db.App, e.lotID)
		})
	}
}

func TestAdminCancel_Pending(t *testing.T) {
	t.Run("without attempt", func(t *testing.T) {
		e := newFeeEnv(t)
		c := newAdminRsvCalls(e)
		d := testsupport.SeedDrivers(t, e.db, 1)[0]
		id := e.reserve(d, arrival1502)

		// The refund choice is ignored: there is no fee to refund.
		code, body := c.cancel(id, cancelBody("full"))
		if code != http.StatusOK {
			t.Fatalf("cancel = %d %v, want 200", code, body)
		}
		for path, want := range map[string]any{
			"data.status": "cancelled", "data.cancelled_by": "admin", "data.refund_reason": nil,
		} {
			if got := field(body, path); got != want {
				t.Errorf("%s = %v, want %v", path, got, want)
			}
		}
		if n := e.count(`select count(*) from refunds`); n != 0 {
			t.Errorf("refund rows = %d, want none", n)
		}
		// F18: the driver is told, with no refund wording.
		email, ok := e.cancelEmail(id)
		if !ok {
			t.Fatal("no reservation_cancelled email (F18)")
		}
		if email["cancelled_by"] != "admin" || email["refund_status"] != "none" || email["refund_reason"] != "" {
			t.Errorf("email payload = %v, want admin none and no reason", email)
		}
		row := testsupport.AssertAudited(t, e.db.Super, "reservation.cancelled_by_admin", id)
		wantAfter := map[string]any{"status": "cancelled", "refund": "none", "refund_reason": nil}
		if !reflect.DeepEqual(row.Before, map[string]any{"status": "pending_payment"}) || !reflect.DeepEqual(row.After, wantAfter) {
			t.Errorf("audit = %+v, want before pending_payment, after %v", row, wantAfter)
		}
		if n := e.held(); n != 0 {
			t.Errorf("slots still held: %d rows", n)
		}
		testsupport.AssertSlotInvariant(t, e.db.App, e.lotID)
	})
	t.Run("with a pending fee", func(t *testing.T) {
		e := newFeeEnv(t)
		c := newAdminRsvCalls(e)
		id, _ := e.payTimeout()
		held := e.held()

		code, body := c.cancel(id, cancelBody("none"))
		if code != http.StatusConflict || errCode(body) != "payment.in_progress" {
			t.Fatalf("cancel = %d %v, want 409 payment.in_progress", code, body)
		}
		if got := e.status(id); got != "pending_payment" {
			t.Errorf("status = %s, want pending_payment", got)
		}
		if n := e.held(); n != held {
			t.Errorf("held rows = %d, want unchanged %d", n, held)
		}
		if _, ok := e.cancelEmail(id); ok {
			t.Error("a refused cancel queued an email")
		}
		if n := e.auditCount("reservation.cancelled_by_admin", id); n != 0 {
			t.Errorf("audit rows = %d, want none", n)
		}
		testsupport.AssertSlotInvariant(t, e.db.App, e.lotID)
	})
}

func TestAdminCancel_NotCancellable(t *testing.T) {
	e := newFeeEnv(t)
	c := newAdminRsvCalls(e)
	statuses := []string{"checked_in", "completed", "cancelled", "expired_unpaid", "expired_no_show"}
	drivers := testsupport.SeedDrivers(t, e.db, len(statuses))
	for i, st := range statuses {
		id := e.reserve(drivers[i], arrival1502)
		if _, err := e.db.Super.Exec(t.Context(),
			`update reservations set status = $2::text, updated_at = $3::timestamptz,
			        confirmed_at = $3, qr_nonce = decode(md5(public_id::text), 'hex'),
			        checked_in_at = case when $2::text in ('checked_in', 'completed') then $3 end,
			        completed_at = case when $2::text = 'completed' then $3 end,
			        cancelled_at = case when $2::text = 'cancelled' then $3 end,
			        cancelled_by = case when $2::text = 'cancelled' then 'driver' end,
			        expired_at = case when $2::text like 'expired%' then $3 end
			 where public_id = $1`, id, st, rsvNow); err != nil {
			t.Fatalf("move %s to %s: %v", id, st, err)
		}

		code, body := c.cancel(id, cancelBody("full"))
		if code != http.StatusConflict || errCode(body) != "reservation.not_cancellable" ||
			field(body, "error.details.status") != st {
			t.Errorf("%s: cancel = %d %v, want 409 reservation.not_cancellable status %s", st, code, body, st)
		}
		if got := e.status(id); got != st {
			t.Errorf("%s: status = %s, want unchanged", st, got)
		}
		if n := e.auditCount("reservation.cancelled_by_admin", id); n != 0 {
			t.Errorf("%s: audit rows = %d, want none", st, n)
		}
	}
	if n := e.count(`select count(*) from refunds`); n != 0 {
		t.Errorf("refund rows = %d, want none", n)
	}
}

// drainNotifications collects what conn receives until it has been quiet for
// quiet, by channel.
func drainNotifications(t *testing.T, conn *pgx.Conn, quiet time.Duration) map[string][]string {
	t.Helper()
	got := map[string][]string{}
	for {
		ctx, stop := context.WithTimeout(t.Context(), quiet)
		n, err := conn.WaitForNotification(ctx)
		stop()
		if err != nil {
			return got
		}
		got[n.Channel] = append(got[n.Channel], n.Payload)
	}
}

func TestAdminCancel_InWindowBumps(t *testing.T) {
	e := newFeeEnv(t)
	c := newAdminRsvCalls(e)
	id, _ := e.paid(arrivalInWindow)
	conn, err := e.db.App.Acquire(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Release()
	if _, err := conn.Exec(t.Context(), `listen lot_changed; listen reservation_changed`); err != nil {
		t.Fatal(err)
	}
	before := e.version()

	if code, body := c.cancel(id, cancelBody("full")); code != http.StatusOK {
		t.Fatalf("cancel = %d %v", code, body)
	}
	if got := e.version(); got != before+1 {
		t.Errorf("version = %d, want %d", got, before+1)
	}
	got := drainNotifications(t, conn.Conn(), 500*time.Millisecond)
	want := map[string][]string{
		"lot_changed":         {fmt.Sprintf("%d:%d", e.lotID, before+1)},
		"reservation_changed": {fmt.Sprintf("%d:%s:cancelled", e.lotID, id)},
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("notifications = %v, want %v", got, want)
	}
	testsupport.AssertSlotInvariant(t, e.db.App, e.lotID)
}

func TestAdminCancel_Errors(t *testing.T) {
	e := newFeeEnv(t)
	c := newAdminRsvCalls(e)
	id, _ := e.paid(arrival1502)

	for name, tc := range map[string]struct {
		body        any
		field, rule string
	}{
		"partial refund": {body: map[string]any{"reason": adminCancelReason, "refund": "partial"}, field: "refund", rule: "oneof"},
		"no refund":      {body: map[string]any{"reason": adminCancelReason}, field: "refund", rule: "required"},
		"unknown key":    {body: map[string]any{"reason": adminCancelReason, "refund": "full", "amount": 1}, field: "amount", rule: "unknown_field"},
	} {
		code, body := c.cancel(id, tc.body)
		fields, _ := field(body, "error.details.fields").([]any)
		if code != http.StatusUnprocessableEntity || errCode(body) != "validation.failed" || len(fields) != 1 ||
			fields[0].(map[string]any)["field"] != tc.field || fields[0].(map[string]any)["rule"] != tc.rule {
			t.Errorf("%s: cancel = %d %v, want 422 %s %s", name, code, body, tc.field, tc.rule)
		}
	}
	for name, body := range map[string]any{
		"no reason":    map[string]any{"refund": "full"},
		"short reason": map[string]any{"reason": "  ab  ", "refund": "full"},
	} {
		code, got := c.cancel(id, body)
		if code != http.StatusUnprocessableEntity || errCode(got) != "admin.reason_required" ||
			field(got, "error.details.min") != 3.0 || field(got, "error.details.max") != 500.0 {
			t.Errorf("%s: cancel = %d %v, want 422 admin.reason_required", name, code, got)
		}
	}
	for name, path := range map[string]string{
		"unknown id": "019a3f00-0000-7000-8000-000000000000", "garbage id": "not-a-uuid",
	} {
		code, body := c.cancel(path, cancelBody("full"))
		if code != http.StatusNotFound || errCode(body) != "reservation.not_found" {
			t.Errorf("%s: cancel = %d %v, want 404 reservation.not_found", name, code, body)
		}
	}
	driver := e.mint(userSpec{role: authz.RoleDriver, status: "active"})
	rec := e.serve(jsonReq(http.MethodPost, "/v1/admin/reservations/"+id+"/cancel", cancelBody("full")), driver.token)
	wantError(t, rec, http.StatusForbidden, "auth.forbidden")

	if got := e.status(id); got != "confirmed" {
		t.Errorf("status = %s, want confirmed after every refusal", got)
	}
	if n := e.auditCount("reservation.cancelled_by_admin", id); n != 0 {
		t.Errorf("audit rows = %d, want none", n)
	}
}

func TestDriverView_ShowsAdminCancel(t *testing.T) {
	e := newFeeEnv(t)
	c := newAdminRsvCalls(e)
	id, tok := e.paid(arrival1502)
	if code, body := c.cancel(id, cancelBody("none")); code != http.StatusOK {
		t.Fatalf("cancel = %d %v", code, body)
	}

	rec := e.serve(jsonReq(http.MethodGet, "/v1/reservations/"+id, nil), tok)
	body := decodeBody(t, rec)
	if rec.Code != http.StatusOK || field(body, "data.status") != "cancelled" || field(body, "data.cancelled_by") != "admin" ||
		field(body, "data.refund_reason") != "admin_override" {
		t.Errorf("driver GET = %d %v, want cancelled by admin, admin_override", rec.Code, body)
	}
}
