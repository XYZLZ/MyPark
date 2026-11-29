// Package monitoring owns the admin views of reconciliation alerts, the
// resolve and refund actions on them, and the audit log read (M4 slice 4).
package monitoring

import (
	"net/url"
	"regexp"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/XYZLZ/MyPark/apps/server/internal/features/alerts"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/keyset"
)

// AlertState is the state filter of the alert list.
type AlertState string

// The two states of an alert (N2).
const (
	StateOpen     AlertState = "open"
	StateResolved AlertState = "resolved"
)

// alertKinds are the kinds the list accepts, in contract order.
var alertKinds = []alerts.Kind{
	alerts.KindReservationUnadmitted, alerts.KindRefundFailed, alerts.KindSensorDrift, alerts.KindStayOverrun,
	alerts.KindSpaceUnassigned,
}

// AlertFilter narrows and pages ListAlerts. Kind is "" for any kind and
// Cursor is "" for the first page.
type AlertFilter struct {
	State  AlertState
	Kind   string
	Cursor string
	Limit  int
}

// ParseAlertFilter reads the alert list query (N2): state (default open),
// kind and limit (M4-31). The cursor is passed through; the service decodes it.
func ParseAlertFilter(q url.Values) (AlertFilter, error) {
	f := AlertFilter{State: StateOpen, Cursor: q.Get("cursor")}
	switch s := AlertState(q.Get("state")); s {
	case "":
	case StateOpen, StateResolved:
		f.State = s
	default:
		return AlertFilter{}, keyset.FieldError("state", "oneof", string(StateOpen)+" "+string(StateResolved))
	}
	if k := q.Get("kind"); k != "" {
		known := false
		for _, a := range alertKinds {
			known = known || string(a) == k
		}
		if !known {
			return AlertFilter{}, keyset.FieldError("kind", "oneof", kindList())
		}
		f.Kind = k
	}
	limit, err := keyset.ParseAdminLimit(q.Get("limit"))
	if err != nil {
		return AlertFilter{}, err
	}
	f.Limit = limit
	return f, nil
}

func kindList() string {
	names := make([]string, len(alertKinds))
	for i, k := range alertKinds {
		names[i] = string(k)
	}
	return strings.Join(names, " ")
}

// AuditFilter narrows and pages the audit list (N9). ActionPattern is already
// escaped for LIKE and ends with %. Start and End bound occurred_at as
// [Start, End).
type AuditFilter struct {
	ActorID       *uuid.UUID
	ActorEmail    string
	ActionPattern string
	EntityType    string
	EntityID      string
	Start, End    *time.Time
	Cursor        string
	Limit         int
}

const (
	maxEmailLen  = 254
	maxActionLen = 60
	uuidTextLen  = 36
)

var (
	actionRe     = regexp.MustCompile(`^[a-z_]+(\.[a-z_]*)?$`)
	entityTypeRe = regexp.MustCompile(`^[a-z_]{1,40}$`)
	entityIDRe   = regexp.MustCompile(`^[A-Za-z0-9_.:-]{1,100}$`)
)

// ParseAuditFilter reads the audit list query (N9). The checks run in a fixed
// order: actor, action, entity_type, entity_id, from, to, the from-after-to
// order and the limit. from and to are lot-local dates in loc.
func ParseAuditFilter(q url.Values, loc *time.Location) (AuditFilter, error) {
	f := AuditFilter{Cursor: q.Get("cursor")}

	if actor := q.Get("actor"); actor != "" {
		switch id, err := uuid.Parse(actor); {
		case err == nil && len(actor) == uuidTextLen:
			f.ActorID = &id
		case strings.Contains(actor, "@") && len(actor) <= maxEmailLen:
			f.ActorEmail = actor
		default:
			return AuditFilter{}, keyset.FieldError("actor", "pattern", "uuid|email")
		}
	}
	if action := q.Get("action"); action != "" {
		if len(action) > maxActionLen || !actionRe.MatchString(action) {
			return AuditFilter{}, keyset.FieldError("action", "pattern", actionRe.String())
		}
		f.ActionPattern = strings.ReplaceAll(action, "_", `\_`) + "%"
	}
	if v := q.Get("entity_type"); v != "" {
		if !entityTypeRe.MatchString(v) {
			return AuditFilter{}, keyset.FieldError("entity_type", "pattern", entityTypeRe.String())
		}
		f.EntityType = v
	}
	if v := q.Get("entity_id"); v != "" {
		if !entityIDRe.MatchString(v) {
			return AuditFilter{}, keyset.FieldError("entity_id", "pattern", entityIDRe.String())
		}
		f.EntityID = v
	}

	from, err := parseDay("from", q.Get("from"), loc)
	if err != nil {
		return AuditFilter{}, err
	}
	to, err := parseDay("to", q.Get("to"), loc)
	if err != nil {
		return AuditFilter{}, err
	}
	if from != nil && to != nil && to.Before(*from) {
		return AuditFilter{}, keyset.FieldError("to", "after", "from")
	}
	if from != nil {
		start := from.UTC()
		f.Start = &start
	}
	if to != nil {
		end := time.Date(to.Year(), to.Month(), to.Day()+1, 0, 0, 0, 0, loc).UTC()
		f.End = &end
	}

	limit, err := keyset.ParseAdminLimit(q.Get("limit"))
	if err != nil {
		return AuditFilter{}, err
	}
	f.Limit = limit
	return f, nil
}

// parseDay reads an optional lot-local YYYY-MM-DD date as its local midnight.
func parseDay(field, raw string, loc *time.Location) (*time.Time, error) {
	if raw == "" {
		return nil, nil
	}
	d, err := time.ParseInLocation(time.DateOnly, raw, loc)
	if err != nil {
		return nil, keyset.FieldError(field, "pattern", "YYYY-MM-DD")
	}
	return &d, nil
}
