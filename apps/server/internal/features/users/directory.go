package users

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/apperr"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/authz"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/errcodes"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/admin"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/audit"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/auth"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/reservations"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/clock"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database/dbgen"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/keyset"
)

// Directory bounds and filter values (M4-31, C18, C19).
const (
	userSearchMax = 100
	// detailReservations is how many reservations the user detail carries.
	detailReservations = 20

	roleDriver  = "driver"
	roleAdmin   = "admin"
	statusGone  = "deleted"
	userEntity  = "user"
	searchField = "q"
)

// userStatuses are the account statuses the filter accepts.
var userStatuses = []string{"pending_verification", "active", "suspended", statusGone}

// idPrefixShape is a typed public-id prefix: hex digits and dashes.
var idPrefixShape = regexp.MustCompile(`^[0-9a-f-]{4,36}$`)

// AdminUserSummary is a directory row (contract AdminUserSummary). A deleted
// account has no email: its stored one is a placeholder.
type AdminUserSummary struct {
	ID        uuid.UUID `json:"id"`
	Email     *string   `json:"email"`
	FirstName string    `json:"first_name"`
	LastName  string    `json:"last_name"`
	Role      string    `json:"role"`
	Status    string    `json:"status"`
	CreatedAt time.Time `json:"created_at"`
}

// AdminVehicle is a live vehicle of a user as staff see it.
type AdminVehicle struct {
	ID           uuid.UUID `json:"id"`
	PlateDisplay string    `json:"plate_display"`
	Make         *string   `json:"make"`
	Model        *string   `json:"model"`
	Color        *string   `json:"color"`
}

// AdminUserDetail is the user detail (contract AdminUserDetail). It carries no
// password data.
type AdminUserDetail struct {
	AdminUserSummary
	Phone                   *string                         `json:"phone"`
	Locale                  string                          `json:"locale"`
	EmailVerifiedAt         *time.Time                      `json:"email_verified_at"`
	ReservationBlockedUntil *time.Time                      `json:"reservation_blocked_until"`
	Vehicles                []AdminVehicle                  `json:"vehicles"`
	Reservations            []reservations.AdminReservation `json:"reservations"`
	ActiveReservationID     *uuid.UUID                      `json:"active_reservation_id"`
}

// UserFilter narrows and pages List. Q, Status and Role are "" for the
// default. Cursor is the opaque cursor of the previous page, "" for the first.
type UserFilter struct {
	Q, Status, Role string
	Cursor          string
	Limit           int
}

// Directory serves the admin driver directory: the list and the detail, and
// the suspend and reactivate actions that follow them (M4-31, M4-32).
type Directory struct {
	tx       database.TxRunnerPort
	pool     *pgxpool.Pool
	res      Reservations
	accounts auth.Accounts
	audit    audit.Recorder
	clk      clock.Clock
}

// NewDirectory returns a Directory. res serves the reservations of a user;
// accounts revokes the sessions of a suspended one.
func NewDirectory(tx database.TxRunnerPort, pool *pgxpool.Pool, res Reservations, accounts auth.Accounts, rec audit.Recorder, clk clock.Clock) *Directory {
	return &Directory{tx: tx, pool: pool, res: res, accounts: accounts, audit: rec, clk: clk}
}

// searchTerms turns the typed q into the lower-case prefix the query matches
// against names and emails, and the public-id prefix when q looks like one.
// Accents are not folded.
func searchTerms(q string) (text, idPrefix string) {
	text = strings.ToLower(strings.TrimFunc(q, unicode.IsSpace))
	if idPrefixShape.MatchString(text) {
		return text, text
	}
	return text, ""
}

// List returns one page of users, newest first, and the next cursor ("" at the
// end). Role defaults to driver; Status to every status except deleted. A
// search is audited as admin.searched with a hash of what was typed, never the
// text.
func (d *Directory) List(ctx context.Context, p authz.Principal, f UserFilter) ([]AdminUserSummary, string, error) {
	if err := admin.Require(p); err != nil {
		return nil, "", err
	}
	if f.Limit < 1 {
		return nil, "", keyset.FieldError("limit", "min", "1")
	}
	if f.Limit > keyset.AdminMaxLimit {
		return nil, "", keyset.FieldError("limit", "max", strconv.Itoa(keyset.AdminMaxLimit))
	}
	params := dbgen.ListAdminUsersParams{Role: roleDriver, PageSize: int32(f.Limit + 1)}
	switch f.Role {
	case "":
	case roleDriver, roleAdmin:
		params.Role = f.Role
	default:
		return nil, "", keyset.FieldError("role", "oneof", roleDriver+" "+roleAdmin)
	}
	if f.Status != "" {
		if !slices.Contains(userStatuses, f.Status) {
			return nil, "", keyset.FieldError("status", "oneof", strings.Join(userStatuses, " "))
		}
		params.Status = pgtype.Text{String: f.Status, Valid: true}
	}
	q := strings.TrimFunc(f.Q, unicode.IsSpace)
	switch {
	case utf8.RuneCountInString(q) > userSearchMax:
		return nil, "", keyset.FieldError(searchField, "max", strconv.Itoa(userSearchMax))
	case strings.ContainsFunc(q, unicode.IsControl):
		return nil, "", keyset.FieldError(searchField, "pattern", "")
	}
	if q != "" {
		text, id := searchTerms(q)
		params.Q = pgtype.Text{String: text, Valid: true}
		params.IDPrefix = pgtype.Text{String: id, Valid: id != ""}
	}
	if f.Cursor != "" {
		at, id, err := keyset.DecodeField(f.Cursor)
		if err != nil {
			return nil, "", err
		}
		params.AfterAt = pgtype.Timestamptz{Time: at, Valid: true}
		params.AfterID = pgtype.UUID{Bytes: id, Valid: true}
	}
	var rows []dbgen.ListAdminUsersRow
	read := func(ctx context.Context) (err error) {
		if rows, err = dbgen.New(database.Conn(ctx, d.pool)).ListAdminUsers(ctx, params); err != nil {
			return fmt.Errorf("users: list admin users: %w", err)
		}
		return nil
	}
	var err error
	if q == "" {
		err = read(ctx)
	} else {
		err = d.tx.InTx(ctx, func(ctx context.Context) error {
			if err := admin.SetTxLimits(ctx); err != nil {
				return err
			}
			if err := read(ctx); err != nil {
				return err
			}
			uid := p.UserID
			return d.audit.Record(ctx, audit.Entry{
				Action: audit.AdminSearched, Actor: audit.ActorAdmin, ActorUserID: &uid, EntityType: userEntity,
				After: map[string]any{"query_hash": admin.QueryHash(q), "filter": searchField},
			})
		})
	}
	if err != nil {
		return nil, "", err
	}
	next := ""
	if len(rows) > f.Limit {
		rows = rows[:f.Limit]
		last := rows[f.Limit-1]
		next = keyset.Encode(last.CreatedAt.Time, last.PublicID)
	}
	out := make([]AdminUserSummary, len(rows))
	for i, r := range rows {
		out[i] = summary(r.PublicID, r.Email, r.FirstName, r.LastName, r.Role, r.Status, r.CreatedAt)
	}
	return out, next, nil
}

// Get returns one user of any status with its live vehicles and its 20 newest
// reservations in the lot, and audits the read as user.viewed. An unknown id
// is 404 user.not_found; the handler answers a malformed one the same way.
func (d *Directory) Get(ctx context.Context, p authz.Principal, lotID int64, id uuid.UUID) (AdminUserDetail, error) {
	if err := admin.Require(p); err != nil {
		return AdminUserDetail{}, err
	}
	var out AdminUserDetail
	err := d.tx.InTx(ctx, func(ctx context.Context) error {
		if err := admin.SetTxLimits(ctx); err != nil {
			return err
		}
		var err error
		if out, err = d.detail(ctx, lotID, id); err != nil {
			return err
		}
		uid := p.UserID
		return d.audit.Record(ctx, audit.Entry{
			Action: audit.UserViewed, Actor: audit.ActorAdmin, ActorUserID: &uid,
			EntityType: userEntity, EntityID: id.String(),
		})
	})
	if err != nil {
		return AdminUserDetail{}, err
	}
	return out, nil
}

// detail loads the user detail without auditing it, so a mutation that answers
// with the detail writes its own audit row only.
func (d *Directory) detail(ctx context.Context, lotID int64, id uuid.UUID) (AdminUserDetail, error) {
	q := dbgen.New(database.Conn(ctx, d.pool))
	u, err := q.GetAdminUser(ctx, id)
	if errors.Is(err, pgx.ErrNoRows) {
		return AdminUserDetail{}, apperr.NotFound(errcodes.UserNotFound)
	}
	if err != nil {
		return AdminUserDetail{}, fmt.Errorf("users: get admin user: %w", err)
	}
	vs, err := q.ListLiveVehiclesOfUser(ctx, u.ID)
	if err != nil {
		return AdminUserDetail{}, fmt.Errorf("users: list vehicles of user: %w", err)
	}
	rs, err := d.res.AdminListForUser(ctx, lotID, u.ID, detailReservations)
	if err != nil {
		return AdminUserDetail{}, fmt.Errorf("users: list reservations of user: %w", err)
	}
	out := AdminUserDetail{
		AdminUserSummary: summary(u.PublicID, u.Email, u.FirstName, u.LastName, u.Role, u.Status, u.CreatedAt),
		Locale:           u.Locale,
		Vehicles:         make([]AdminVehicle, len(vs)),
		Reservations:     rs,
	}
	if u.Phone.Valid {
		out.Phone = &u.Phone.String
	}
	if u.EmailVerifiedAt.Valid {
		t := u.EmailVerifiedAt.Time.UTC()
		out.EmailVerifiedAt = &t
	}
	// Only a block that is still running is shown.
	if u.ReservationBlockedUntil.Valid && u.ReservationBlockedUntil.Time.After(d.clk.Now()) {
		t := u.ReservationBlockedUntil.Time.UTC()
		out.ReservationBlockedUntil = &t
	}
	for i, v := range vs {
		out.Vehicles[i] = AdminVehicle{ID: v.PublicID, PlateDisplay: v.PlateDisplay, Make: &vs[i].Make, Model: &vs[i].Model, Color: &vs[i].Color}
	}
	// A driver holds one active reservation, and creating another needs the
	// first to end, so the active one is always among the newest.
	for _, r := range rs {
		if r.Status == reservations.StatusPendingPayment || r.Status == reservations.StatusConfirmed || r.Status == reservations.StatusCheckedIn {
			rid := r.ID
			out.ActiveReservationID = &rid
			break
		}
	}
	return out, nil
}

// summary builds a directory row. The stored email of a deleted account is a
// placeholder (EraseAuthUser), so it is never shown.
func summary(id uuid.UUID, email, first, last, role, status string, created pgtype.Timestamptz) AdminUserSummary {
	s := AdminUserSummary{ID: id, FirstName: first, LastName: last, Role: role, Status: status, CreatedAt: created.Time.UTC()}
	if status != statusGone {
		s.Email = &email
	}
	return s
}
