package monitoring

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/authz"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/admin"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/audit"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database/dbgen"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/keyset"
)

// auditScope is the entity_type of the admin.searched row an email search
// writes: the scope that was searched, like the user and reservation searches.
const auditScope = "audit_log"

// AuditActor is who performed an audited action (contract AuditEntry.actor).
// Kind is one of user, admin, system and anonymous. ID is the actor's public
// id, null for a system or anonymous row. Email is set only for an actor whose
// role is admin (U6).
type AuditActor struct {
	Kind  string     `json:"kind"`
	ID    *uuid.UUID `json:"id"`
	Email *string    `json:"email"`
}

// AuditEntry is one audit row (contract AuditEntry). It has no ip (U6). ID is
// an opaque cursor-shaped string, one decode away from the row's bigint; the
// audit id is not secret.
type AuditEntry struct {
	ID         string          `json:"id"`
	OccurredAt time.Time       `json:"occurred_at"`
	Actor      AuditActor      `json:"actor"`
	Action     string          `json:"action"`
	EntityType *string         `json:"entity_type"`
	EntityID   *string         `json:"entity_id"`
	Reason     *string         `json:"reason"`
	Before     json.RawMessage `json:"before"`
	After      json.RawMessage `json:"after"`
	RequestID  *string         `json:"request_id"`
}

// ListAudit returns one page of the audit log for the filter and the next
// cursor ("" at the end), newest first (N9, M4-32). It runs in one bounded
// transaction. A first page filtered by an actor email also writes one
// admin.searched row holding only the query hash (M4-34): the next pages and
// the other filters write nothing.
func (s *Service) ListAudit(ctx context.Context, p authz.Principal, f AuditFilter) ([]AuditEntry, string, error) {
	if f.Limit < 1 {
		return nil, "", keyset.FieldError("limit", "min", "1")
	}
	if f.Limit > keyset.AdminMaxLimit {
		return nil, "", keyset.FieldError("limit", "max", fmt.Sprint(keyset.AdminMaxLimit))
	}
	arg := dbgen.ListAuditEntriesParams{RowLimit: int32(f.Limit + 1)}
	if f.ActorID != nil {
		arg.ActorID = pgtype.UUID{Bytes: *f.ActorID, Valid: true}
	}
	arg.ActorEmail = optText(f.ActorEmail)
	arg.ActionPattern = optText(f.ActionPattern)
	arg.EntityType = optText(f.EntityType)
	arg.EntityID = optText(f.EntityID)
	if f.Start != nil {
		arg.StartAt = pgtype.Timestamptz{Time: *f.Start, Valid: true}
	}
	if f.End != nil {
		arg.EndAt = pgtype.Timestamptz{Time: *f.End, Valid: true}
	}
	if f.Cursor != "" {
		at, id, err := keyset.DecodeIDField(f.Cursor)
		if err != nil {
			return nil, "", err
		}
		arg.CursorAt = pgtype.Timestamptz{Time: at, Valid: true}
		arg.CursorID = pgtype.Int8{Int64: id, Valid: true}
	}

	var rows []dbgen.ListAuditEntriesRow
	err := s.read(ctx, p, func(ctx context.Context, q *dbgen.Queries) (err error) {
		if rows, err = q.ListAuditEntries(ctx, arg); err != nil {
			return wrap(err, "list audit entries")
		}
		if f.ActorEmail == "" || f.Cursor != "" {
			return nil
		}
		uid := p.UserID
		return s.audit.Record(ctx, audit.Entry{
			Action: audit.AdminSearched, Actor: audit.ActorAdmin, ActorUserID: &uid, EntityType: auditScope,
			After: map[string]any{"query_hash": admin.QueryHash(f.ActorEmail), "filter": "actor"},
		})
	})
	if err != nil {
		return nil, "", err
	}

	next := ""
	if len(rows) > f.Limit {
		rows = rows[:f.Limit]
		last := rows[f.Limit-1]
		next = keyset.EncodeID(last.OccurredAt.Time, last.ID)
	}
	out := make([]AuditEntry, len(rows))
	for i, r := range rows {
		out[i] = auditEntry(r)
	}
	return out, next, nil
}

func auditEntry(r dbgen.ListAuditEntriesRow) AuditEntry {
	e := AuditEntry{
		ID: keyset.EncodeID(r.OccurredAt.Time, r.ID), OccurredAt: r.OccurredAt.Time,
		Actor:  AuditActor{Kind: r.ActorKind},
		Action: r.Action, EntityType: textPtr(r.EntityType), EntityID: textPtr(r.EntityID),
		Reason: textPtr(r.Reason), Before: r.Before, After: r.After, RequestID: textPtr(r.RequestID),
	}
	if r.ActorPublicID.Valid {
		id := uuid.UUID(r.ActorPublicID.Bytes)
		e.Actor.ID = &id
	}
	if r.ActorEmail != "" {
		email := r.ActorEmail
		e.Actor.Email = &email
	}
	return e
}

func optText(s string) pgtype.Text { return pgtype.Text{String: s, Valid: s != ""} }

func textPtr(t pgtype.Text) *string {
	if !t.Valid {
		return nil
	}
	return &t.String
}
