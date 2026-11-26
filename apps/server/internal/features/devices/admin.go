package devices

import (
	"context"
	"errors"
	"fmt"
	"io"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/apperr"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/authz"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/errcodes"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/admin"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/audit"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/clock"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database/dbgen"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/keyset"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/secretbox"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/validation"
)

// Device name bounds, in runes, after trimming (the table checks 1..60).
const (
	nameMin = 1
	nameMax = 60
)

// Device statuses of the admin filter and body.
const (
	statusActive  = StatusActive
	statusRevoked = "revoked"
)

// AdminDevice is a device as staff see it (contract AdminDevice). It never
// carries the secret.
type AdminDevice struct {
	ID         uuid.UUID        `json:"id"`
	Kind       authz.DeviceKind `json:"kind"`
	Name       string           `json:"name"`
	Status     string           `json:"status"`
	Fleet      bool             `json:"fleet"`
	LastSeenAt *time.Time       `json:"last_seen_at"`
	CreatedAt  time.Time        `json:"created_at"`
	RevokedAt  *time.Time       `json:"revoked_at"`
}

// DeviceFilter narrows and pages ListDevices. Kind and Status are "" for any.
// Cursor is the opaque cursor of the previous page, "" for the first.
type DeviceFilter struct {
	Kind, Status string
	Cursor       string
	Limit        int
}

// CreateInput is a device registration. Name and Reason are the raw admin text.
type CreateInput struct {
	Kind         authz.DeviceKind
	Name, Reason string
}

// Admin registers, lists, re-keys and disables the pilot lot's devices (M4-28).
// A device secret leaves it only as the shown string of Create and RotateKey:
// it is stored sealed and never logged, audited or put in an error.
type Admin struct {
	tx     database.TxRunnerPort
	pool   *pgxpool.Pool
	sealer *secretbox.Sealer
	audit  audit.Recorder
	clk    clock.Clock
	rand   io.Reader
}

// NewAdmin returns an Admin. rand is the entropy source of new secrets
// (crypto/rand in production).
func NewAdmin(tx database.TxRunnerPort, pool *pgxpool.Pool, sealer *secretbox.Sealer, rec audit.Recorder, clk clock.Clock, rand io.Reader) *Admin {
	return &Admin{tx: tx, pool: pool, sealer: sealer, audit: rec, clk: clk, rand: rand}
}

// now is the clock at the database's microsecond precision.
func (a *Admin) now() time.Time { return a.clk.Now().Truncate(time.Microsecond) }

// List returns one page of the pilot lot's devices, newest registered first,
// and the next cursor ("" at the end).
func (a *Admin) List(ctx context.Context, p authz.Principal, f DeviceFilter) ([]AdminDevice, string, error) {
	if err := admin.Require(p); err != nil {
		return nil, "", err
	}
	if f.Limit < 1 {
		return nil, "", keyset.FieldError("limit", "min", "1")
	}
	if f.Limit > keyset.AdminMaxLimit {
		return nil, "", keyset.FieldError("limit", "max", strconv.Itoa(keyset.AdminMaxLimit))
	}
	params := dbgen.ListAdminDevicesParams{PageSize: int32(f.Limit + 1)}
	if f.Kind != "" {
		if _, ok := kindMatrix[authz.DeviceKind(f.Kind)]; !ok {
			return nil, "", keyset.FieldError("kind", "oneof", kindList)
		}
		params.Kind = pgtype.Text{String: f.Kind, Valid: true}
	}
	switch f.Status {
	case "":
	case statusActive, statusRevoked:
		params.Status = pgtype.Text{String: f.Status, Valid: true}
	default:
		return nil, "", keyset.FieldError("status", "oneof", statusActive+" "+statusRevoked)
	}
	if f.Cursor != "" {
		at, id, err := keyset.DecodeField(f.Cursor)
		if err != nil {
			return nil, "", err
		}
		params.AfterAt = ts(at)
		params.AfterID = pgtype.UUID{Bytes: id, Valid: true}
	}
	q := dbgen.New(database.Conn(ctx, a.pool))
	pilot, err := admin.PilotLot(ctx, q)
	if err != nil {
		return nil, "", err
	}
	params.LotID = pilot.ID
	rows, err := q.ListAdminDevices(ctx, params)
	if err != nil {
		return nil, "", fmt.Errorf("devices: list admin devices: %w", err)
	}
	next := ""
	if len(rows) > f.Limit {
		rows = rows[:f.Limit]
		last := rows[f.Limit-1]
		next = keyset.Encode(last.CreatedAt.Time, last.PublicID)
	}
	out := make([]AdminDevice, len(rows))
	for i, r := range rows {
		out[i] = deviceView(r.PublicID, r.Kind, r.Name, r.Status, r.LastSeenAt, r.CreatedAt, r.RevokedAt)
	}
	return out, next, nil
}

// Create registers a device with a new secret and returns it with the secret
// as shown to the admin, once.
func (a *Admin) Create(ctx context.Context, p authz.Principal, in CreateInput) (AdminDevice, string, error) {
	if err := admin.Require(p); err != nil {
		return AdminDevice{}, "", err
	}
	reason, err := admin.ParseReason(in.Reason)
	if err != nil {
		return AdminDevice{}, "", err
	}
	name := strings.TrimFunc(in.Name, unicode.IsSpace)
	if err := checkCreate(in.Kind, name); err != nil {
		return AdminDevice{}, "", err
	}
	raw, shown, err := NewSecret(a.rand)
	if err != nil {
		return AdminDevice{}, "", apperr.New(apperr.KindInternal, errcodes.InternalUnexpected).Wrap(err)
	}
	defer clear(raw)
	sealed, keyID, err := a.sealer.Seal(raw)
	if err != nil {
		return AdminDevice{}, "", apperr.New(apperr.KindInternal, errcodes.InternalUnexpected).
			Wrap(fmt.Errorf("devices: seal new secret: %w", err))
	}
	var out AdminDevice
	err = a.tx.InTx(ctx, func(ctx context.Context) error {
		q, lotID, err := a.txStart(ctx)
		if err != nil {
			return err
		}
		id, err := q.InsertDevice(ctx, dbgen.InsertDeviceParams{
			LotID: lotID, Kind: string(in.Kind), Name: name, SecretCiphertext: sealed, SecretKeyID: keyID, Now: ts(a.now()),
		})
		if err != nil {
			if pgErr, ok := errors.AsType[*pgconn.PgError](err); ok && pgErr.Code == "23505" &&
				pgErr.ConstraintName == "devices_lot_id_name_key" {
				return apperr.Conflict(errcodes.DeviceNameTaken)
			}
			return fmt.Errorf("devices: insert device: %w", err)
		}
		if out, err = view(ctx, q, lotID, id); err != nil {
			return err
		}
		return a.audit.Record(ctx, audit.Entry{
			Action: audit.DeviceCreated, Actor: audit.ActorAdmin, ActorUserID: &p.UserID,
			EntityType: "device", EntityID: id.String(), Reason: reason,
			After: map[string]any{"device_id": id.String(), "kind": string(in.Kind)},
		})
	})
	if err != nil {
		return AdminDevice{}, "", err
	}
	return out, shown, nil
}

// RotateKey replaces the secret of an active, non-fleet device and returns the
// device with the new secret as shown to the admin, once. The old secret stops
// working at once: the authenticator opens the stored secret on every request.
func (a *Admin) RotateKey(ctx context.Context, p authz.Principal, id uuid.UUID, rawReason string) (AdminDevice, string, error) {
	if err := admin.Require(p); err != nil {
		return AdminDevice{}, "", err
	}
	reason, err := admin.ParseReason(rawReason)
	if err != nil {
		return AdminDevice{}, "", err
	}
	var (
		out   AdminDevice
		shown string
	)
	err = a.tx.InTx(ctx, func(ctx context.Context) error {
		q, lotID, err := a.txStart(ctx)
		if err != nil {
			return err
		}
		row, err := lock(ctx, q, lotID, id)
		if err != nil {
			return err
		}
		switch {
		case IsFleet(id):
			return apperr.Conflict(errcodes.DeviceFleetManaged)
		case row.Status != statusActive:
			return apperr.Conflict(errcodes.DeviceRevoked)
		}
		raw, text, err := NewSecret(a.rand)
		if err != nil {
			return apperr.New(apperr.KindInternal, errcodes.InternalUnexpected).Wrap(err)
		}
		defer clear(raw)
		sealed, keyID, err := a.sealer.Seal(raw)
		if err != nil {
			return apperr.New(apperr.KindInternal, errcodes.InternalUnexpected).
				Wrap(fmt.Errorf("devices: seal new secret: %w", err))
		}
		n, err := q.RotateDeviceSecret(ctx, dbgen.RotateDeviceSecretParams{ID: row.ID, SecretCiphertext: sealed, SecretKeyID: keyID})
		if err != nil {
			return fmt.Errorf("devices: rotate device secret: %w", err)
		}
		if n != 1 {
			return apperr.Conflict(errcodes.DeviceRevoked)
		}
		if out, err = view(ctx, q, lotID, id); err != nil {
			return err
		}
		shown = text
		return a.audit.Record(ctx, audit.Entry{
			Action: audit.DeviceKeyRotated, Actor: audit.ActorAdmin, ActorUserID: &p.UserID,
			EntityType: "device", EntityID: id.String(), Reason: reason,
			After: map[string]any{"device_id": id.String()},
		})
	})
	if err != nil {
		return AdminDevice{}, "", err
	}
	return out, shown, nil
}

// Disable revokes a device: its next event is refused. Disabling a revoked
// device is a success that changes and audits nothing.
func (a *Admin) Disable(ctx context.Context, p authz.Principal, id uuid.UUID, rawReason string) (AdminDevice, error) {
	if err := admin.Require(p); err != nil {
		return AdminDevice{}, err
	}
	reason, err := admin.ParseReason(rawReason)
	if err != nil {
		return AdminDevice{}, err
	}
	var out AdminDevice
	err = a.tx.InTx(ctx, func(ctx context.Context) error {
		q, lotID, err := a.txStart(ctx)
		if err != nil {
			return err
		}
		row, err := lock(ctx, q, lotID, id)
		if err != nil {
			return err
		}
		if row.Status != statusActive {
			out = deviceView(row.PublicID, row.Kind, row.Name, row.Status, row.LastSeenAt, row.CreatedAt, row.RevokedAt)
			return nil
		}
		n, err := q.RevokeDevice(ctx, dbgen.RevokeDeviceParams{ID: row.ID, Now: ts(a.now())})
		if err != nil {
			return fmt.Errorf("devices: revoke device: %w", err)
		}
		if n != 1 {
			return fmt.Errorf("devices: revoke device %s: %d rows changed", id, n)
		}
		if out, err = view(ctx, q, lotID, id); err != nil {
			return err
		}
		return a.audit.Record(ctx, audit.Entry{
			Action: audit.DeviceDisabled, Actor: audit.ActorAdmin, ActorUserID: &p.UserID,
			EntityType: "device", EntityID: id.String(), Reason: reason,
			Before: map[string]any{"status": statusActive}, After: map[string]any{"status": statusRevoked},
		})
	})
	if err != nil {
		return AdminDevice{}, err
	}
	return out, nil
}

// txStart applies the admin transaction limits and resolves the pilot lot.
func (a *Admin) txStart(ctx context.Context) (*dbgen.Queries, int64, error) {
	if err := admin.SetTxLimits(ctx); err != nil {
		return nil, 0, err
	}
	q := dbgen.New(database.Conn(ctx, a.pool))
	pilot, err := admin.PilotLot(ctx, q)
	if err != nil {
		return nil, 0, err
	}
	return q, pilot.ID, nil
}

// lock reads and locks the device row, or answers 404 device.not_found.
func lock(ctx context.Context, q *dbgen.Queries, lotID int64, id uuid.UUID) (dbgen.GetDeviceForUpdateRow, error) {
	row, err := q.GetDeviceForUpdate(ctx, dbgen.GetDeviceForUpdateParams{LotID: lotID, PublicID: id})
	if errors.Is(err, pgx.ErrNoRows) {
		return row, apperr.NotFound(errcodes.DeviceNotFound)
	}
	if err != nil {
		return row, fmt.Errorf("devices: lock device: %w", err)
	}
	return row, nil
}

// view re-reads a device in the transaction, so the body shows what committed.
func view(ctx context.Context, q *dbgen.Queries, lotID int64, id uuid.UUID) (AdminDevice, error) {
	row, err := lock(ctx, q, lotID, id)
	if err != nil {
		return AdminDevice{}, err
	}
	return deviceView(row.PublicID, row.Kind, row.Name, row.Status, row.LastSeenAt, row.CreatedAt, row.RevokedAt), nil
}

// kindList is the oneof parameter naming the device kinds, in a fixed order
// (kindMatrix is a map).
const kindList = "podium dispenser entry_barrier exit_barrier pay_station sensor_gateway"

// checkCreate validates the kind and the trimmed name, reporting every bad
// field at once.
func checkCreate(kind authz.DeviceKind, name string) error {
	var fields []validation.FieldError
	if _, ok := kindMatrix[kind]; !ok {
		fields = append(fields, validation.FieldError{Field: "kind", Rule: "oneof", Param: kindList})
	}
	switch n := utf8.RuneCountInString(name); {
	case n < nameMin:
		fields = append(fields, validation.FieldError{Field: "name", Rule: "min", Param: strconv.Itoa(nameMin)})
	case n > nameMax:
		fields = append(fields, validation.FieldError{Field: "name", Rule: "max", Param: strconv.Itoa(nameMax)})
	}
	if len(fields) == 0 {
		return nil
	}
	return apperr.Invalid(errcodes.ValidationFailed).
		WithDetails(map[string]any{"fields": fields}).Wrap(&validation.Error{Fields: fields})
}

func deviceView(id uuid.UUID, kind, name, status string, lastSeen, created, revoked pgtype.Timestamptz) AdminDevice {
	d := AdminDevice{
		ID: id, Kind: authz.DeviceKind(kind), Name: name, Status: status, Fleet: IsFleet(id), CreatedAt: created.Time,
	}
	if lastSeen.Valid {
		t := lastSeen.Time
		d.LastSeenAt = &t
	}
	if revoked.Valid {
		t := revoked.Time
		d.RevokedAt = &t
	}
	return d
}

func ts(t time.Time) pgtype.Timestamptz { return pgtype.Timestamptz{Time: t, Valid: true} }
