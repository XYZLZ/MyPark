package tariffs

import (
	"context"
	"errors"
	"fmt"
	"strconv"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/authz"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/admin"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/audit"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/clock"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database/dbgen"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/keyset"
)

// Author is the admin who saved a version, as staff see it.
type Author struct {
	ID        uuid.UUID `json:"id"`
	Email     string    `json:"email"`
	FirstName string    `json:"first_name"`
	LastName  string    `json:"last_name"`
}

// TariffVersionView is a stored tariff version with its computed state
// (contract TariffVersion). CreatedBy is nil for a seeded version or a
// deleted account.
type TariffVersionView struct {
	ID                     int64     `json:"id"`
	FirstHourCents         int64     `json:"first_hour_cents"`
	AdditionalHourCents    int64     `json:"additional_hour_cents"`
	DailyCapCents          int64     `json:"daily_cap_cents"`
	LostTicketCents        int64     `json:"lost_ticket_cents"`
	ReservationFeeCents    int64     `json:"reservation_fee_cents"`
	ExitGraceMinutes       int       `json:"exit_grace_minutes"`
	PostPaymentExitMinutes int       `json:"post_payment_exit_minutes"`
	EffectiveFrom          time.Time `json:"effective_from"`
	CreatedAt              time.Time `json:"created_at"`
	CreatedBy              *Author   `json:"created_by"`
	State                  State     `json:"state"`
}

// PolicyVersionView is a stored policy version with its computed state
// (contract PolicyVersion).
type PolicyVersionView struct {
	ID                   int64     `json:"id"`
	MaxReservablePct     int       `json:"max_reservable_pct"`
	BookingHorizonDays   int       `json:"booking_horizon_days"`
	ArrivalGraceMin      int       `json:"arrival_grace_min"`
	EarlyArrivalMin      int       `json:"early_arrival_min"`
	PaymentTimeoutMin    int       `json:"payment_timeout_min"`
	MaxActivePerUser     int       `json:"max_active_per_user"`
	SlotMin              int       `json:"slot_min"`
	NoShowBlockThreshold int       `json:"noshow_block_threshold"`
	NoShowWindowDays     int       `json:"noshow_window_days"`
	NoShowBlockDays      int       `json:"noshow_block_days"`
	EffectiveFrom        time.Time `json:"effective_from"`
	CreatedAt            time.Time `json:"created_at"`
	CreatedBy            *Author   `json:"created_by"`
	State                State     `json:"state"`
}

// TariffInput is a tariff save. Values.EffectiveFrom is ignored: the start
// is EffectiveFrom (nil means now). Reason is the raw admin text.
type TariffInput struct {
	Values        Tariff
	EffectiveFrom *time.Time
	Reason        string
}

// PolicyInput is a policy save, as TariffInput.
type PolicyInput struct {
	Values        PolicyValues
	EffectiveFrom *time.Time
	Reason        string
}

// Admin lists and saves the pilot lot's tariff and policy versions (M4-17,
// M4-18). Versions are never edited: every save is a new row.
type Admin struct {
	tx    database.TxRunnerPort
	pool  *pgxpool.Pool
	audit audit.Recorder
	clk   clock.Clock
}

// NewAdmin returns an Admin.
func NewAdmin(tx database.TxRunnerPort, pool *pgxpool.Pool, rec audit.Recorder, clk clock.Clock) *Admin {
	return &Admin{tx: tx, pool: pool, audit: rec, clk: clk}
}

// now is the clock at the database's microsecond precision, so a version
// saved "now" is in force at exactly that instant.
func (a *Admin) now() time.Time { return a.clk.Now().Truncate(time.Microsecond) }

// ListTariffs returns one page of the pilot lot's tariff versions, newest
// saved first, and the next cursor ("" at the end).
func (a *Admin) ListTariffs(ctx context.Context, p authz.Principal, cursor string, limit int) ([]TariffVersionView, string, error) {
	q, lotID, page, err := a.listStart(ctx, p, cursor, limit)
	if err != nil {
		return nil, "", err
	}
	rows, err := q.ListTariffVersions(ctx, dbgen.ListTariffVersionsParams{
		LotID: lotID, AfterAt: page.afterAt, AfterID: page.afterID, PageSize: int32(limit + 1),
	})
	if err != nil {
		return nil, "", fmt.Errorf("tariffs: list tariff versions: %w", err)
	}
	// Read after the page: the table is append-only, so every listed row is
	// among the refs even when a save commits in between.
	refs, err := tariffRefs(ctx, q, lotID)
	if err != nil {
		return nil, "", err
	}
	next := ""
	if len(rows) > limit {
		rows = rows[:limit]
		last := rows[limit-1].TariffVersion
		next = keyset.EncodeID(last.CreatedAt.Time, last.ID)
	}
	now := a.now()
	out := make([]TariffVersionView, len(rows))
	for i, r := range rows {
		out[i] = tariffView(r, refs, now)
	}
	return out, next, nil
}

// CreateTariff saves a new tariff version of the pilot lot. The audit row
// names the fields that differ from the version in force now.
func (a *Admin) CreateTariff(ctx context.Context, p authz.Principal, in TariffInput) (TariffVersionView, error) {
	now := a.now() // one read: effective_from "now" equals created_at
	reason, from, err := a.createStart(p, in.Reason, in.EffectiveFrom, FieldsError(CheckTariff(in.Values)), now)
	if err != nil {
		return TariffVersionView{}, err
	}
	t := in.Values
	var out TariffVersionView
	err = a.tx.InTx(ctx, func(ctx context.Context) error {
		q, lotID, err := a.txStart(ctx)
		if err != nil {
			return err
		}
		changed := tariffFields()
		cur, err := q.GetTariffVersionAt(ctx, dbgen.GetTariffVersionAtParams{LotID: lotID, At: ts(now)})
		switch {
		case err == nil:
			changed = tariffChanged(cur, t)
		case !errors.Is(err, pgx.ErrNoRows):
			return fmt.Errorf("tariffs: read the tariff in force: %w", err)
		}
		id, err := q.InsertTariffVersionBy(ctx, dbgen.InsertTariffVersionByParams{
			LotID: lotID, EffectiveFrom: ts(from), FirstHourCents: t.FirstHour, AdditionalHourCents: t.AdditionalHour,
			ExitGraceMin: minutes(t.ExitGrace), PostPaymentExitMin: minutes(t.PostPaymentExit), DailyCapCents: t.DailyCap,
			LostTicketCents: t.LostTicket, ReservationFeeCents: t.ReservationFee,
			CreatedBy: pgtype.Int8{Int64: p.UserID, Valid: true}, Now: ts(now),
		})
		if err != nil {
			return insertError("tariff", err)
		}
		rows, err := q.ListTariffVersions(ctx, dbgen.ListTariffVersionsParams{
			LotID: lotID, OnlyID: pgtype.Int8{Int64: id, Valid: true}, PageSize: 1,
		})
		if err != nil || len(rows) != 1 {
			return fmt.Errorf("tariffs: re-read tariff version %d: %d rows, %w", id, len(rows), err)
		}
		refs, err := tariffRefs(ctx, q, lotID)
		if err != nil {
			return err
		}
		out = tariffView(rows[0], refs, now)
		return a.record(ctx, p, audit.TariffVersionCreated, "tariff_version", id, from, changed, reason)
	})
	if err != nil {
		return TariffVersionView{}, err
	}
	return out, nil
}

// ListPolicies is ListTariffs for the reservation policy.
func (a *Admin) ListPolicies(ctx context.Context, p authz.Principal, cursor string, limit int) ([]PolicyVersionView, string, error) {
	q, lotID, page, err := a.listStart(ctx, p, cursor, limit)
	if err != nil {
		return nil, "", err
	}
	rows, err := q.ListPolicyVersions(ctx, dbgen.ListPolicyVersionsParams{
		LotID: lotID, AfterAt: page.afterAt, AfterID: page.afterID, PageSize: int32(limit + 1),
	})
	if err != nil {
		return nil, "", fmt.Errorf("tariffs: list policy versions: %w", err)
	}
	refs, err := policyRefs(ctx, q, lotID)
	if err != nil {
		return nil, "", err
	}
	next := ""
	if len(rows) > limit {
		rows = rows[:limit]
		last := rows[limit-1].PolicyVersion
		next = keyset.EncodeID(last.CreatedAt.Time, last.ID)
	}
	now := a.now()
	out := make([]PolicyVersionView, len(rows))
	for i, r := range rows {
		out[i] = policyView(r, refs, now)
	}
	return out, next, nil
}

// CreatePolicy is CreateTariff for the reservation policy.
func (a *Admin) CreatePolicy(ctx context.Context, p authz.Principal, in PolicyInput) (PolicyVersionView, error) {
	now := a.now()
	reason, from, err := a.createStart(p, in.Reason, in.EffectiveFrom, FieldsError(CheckPolicy(in.Values)), now)
	if err != nil {
		return PolicyVersionView{}, err
	}
	v := in.Values
	var out PolicyVersionView
	err = a.tx.InTx(ctx, func(ctx context.Context) error {
		q, lotID, err := a.txStart(ctx)
		if err != nil {
			return err
		}
		changed := policyFields()
		cur, err := q.GetPolicyVersionAt(ctx, dbgen.GetPolicyVersionAtParams{LotID: lotID, At: ts(now)})
		switch {
		case err == nil:
			changed = policyChanged(cur, v)
		case !errors.Is(err, pgx.ErrNoRows):
			return fmt.Errorf("tariffs: read the policy in force: %w", err)
		}
		id, err := q.InsertPolicyVersionBy(ctx, dbgen.InsertPolicyVersionByParams{
			LotID: lotID, EffectiveFrom: ts(from), MaxReservablePct: int32(v.MaxReservablePct),
			BookingHorizonDays: int32(v.BookingHorizonDays), ArrivalGraceMin: int32(v.ArrivalGraceMin),
			EarlyArrivalMin: int32(v.EarlyArrivalMin), PaymentTimeoutMin: int32(v.PaymentTimeoutMin),
			MaxActivePerUser: int32(v.MaxActivePerUser), SlotMin: int32(v.SlotMin),
			NoshowBlockThreshold: int32(v.NoShowThreshold), NoshowWindowDays: int32(v.NoShowWindowDays),
			NoshowBlockDays: int32(v.NoShowBlockDays), CreatedBy: pgtype.Int8{Int64: p.UserID, Valid: true}, Now: ts(now),
		})
		if err != nil {
			return insertError("policy", err)
		}
		rows, err := q.ListPolicyVersions(ctx, dbgen.ListPolicyVersionsParams{
			LotID: lotID, OnlyID: pgtype.Int8{Int64: id, Valid: true}, PageSize: 1,
		})
		if err != nil || len(rows) != 1 {
			return fmt.Errorf("tariffs: re-read policy version %d: %d rows, %w", id, len(rows), err)
		}
		refs, err := policyRefs(ctx, q, lotID)
		if err != nil {
			return err
		}
		out = policyView(rows[0], refs, now)
		return a.record(ctx, p, audit.PolicyVersionCreated, "policy_version", id, from, changed, reason)
	})
	if err != nil {
		return PolicyVersionView{}, err
	}
	return out, nil
}

type pageAfter struct {
	afterAt pgtype.Timestamptz
	afterID pgtype.Int8
}

// listStart checks the principal and the cursor and resolves the pilot lot.
func (a *Admin) listStart(ctx context.Context, p authz.Principal, cursor string, limit int) (*dbgen.Queries, int64, pageAfter, error) {
	var page pageAfter
	if err := admin.Require(p); err != nil {
		return nil, 0, page, err
	}
	// The handler parses the limit (keyset.ParseAdminLimit); this guards a
	// direct caller from an empty or unbounded page, with the same rules.
	if limit < 1 {
		return nil, 0, page, keyset.FieldError("limit", "min", "1")
	}
	if limit > keyset.AdminMaxLimit {
		return nil, 0, page, keyset.FieldError("limit", "max", strconv.Itoa(keyset.AdminMaxLimit))
	}
	if cursor != "" {
		at, id, err := keyset.DecodeIDField(cursor)
		if err != nil {
			return nil, 0, page, err
		}
		page = pageAfter{afterAt: ts(at), afterID: pgtype.Int8{Int64: id, Valid: true}}
	}
	q := dbgen.New(database.Conn(ctx, a.pool))
	pilot, err := admin.PilotLot(ctx, q)
	if err != nil {
		return nil, 0, page, err
	}
	return q, pilot.ID, page, nil
}

// createStart runs the checks a save makes before its transaction, in the
// order the form shows them: role, reason, values, start.
func (a *Admin) createStart(p authz.Principal, rawReason string, rawFrom *time.Time, valuesErr error, now time.Time) (string, time.Time, error) {
	if err := admin.Require(p); err != nil {
		return "", time.Time{}, err
	}
	reason, err := admin.ParseReason(rawReason)
	if err != nil {
		return "", time.Time{}, err
	}
	if valuesErr != nil {
		return "", time.Time{}, valuesErr
	}
	from, err := NormalizeEffectiveFrom(rawFrom, now)
	if err != nil {
		return "", time.Time{}, err
	}
	return reason, from, nil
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

// record writes the one audit row of a save. The entity id is the version
// number, the only id these tables have (preflight F2).
func (a *Admin) record(ctx context.Context, p authz.Principal, action, entity string, id int64, from time.Time, changed []string, reason string) error {
	uid := p.UserID
	return a.audit.Record(ctx, audit.Entry{
		Action: action, Actor: audit.ActorAdmin, ActorUserID: &uid,
		EntityType: entity, EntityID: strconv.FormatInt(id, 10), Reason: reason,
		After: map[string]any{"version_id": id, "effective_from": from.UTC().Format(time.RFC3339Nano), "changed": changed},
	})
}

// insertError maps the unique (lot_id, effective_from) clash to reason
// taken. The transaction is aborted either way.
func insertError(kind string, err error) error {
	if pgErr, ok := errors.AsType[*pgconn.PgError](err); ok && pgErr.Code == "23505" &&
		pgErr.ConstraintName == kind+"_versions_lot_id_effective_from_key" {
		return EffectiveFromInvalid("taken")
	}
	return fmt.Errorf("tariffs: insert %s version: %w", kind, err)
}

func tariffRefs(ctx context.Context, q *dbgen.Queries, lotID int64) ([]VersionRef, error) {
	rows, err := q.ListTariffVersionRefs(ctx, lotID)
	if err != nil {
		return nil, fmt.Errorf("tariffs: tariff version refs: %w", err)
	}
	out := make([]VersionRef, len(rows))
	for i, r := range rows {
		out[i] = VersionRef{ID: r.ID, EffectiveFrom: r.EffectiveFrom.Time}
	}
	return out, nil
}

func policyRefs(ctx context.Context, q *dbgen.Queries, lotID int64) ([]VersionRef, error) {
	rows, err := q.ListPolicyVersionRefs(ctx, lotID)
	if err != nil {
		return nil, fmt.Errorf("tariffs: policy version refs: %w", err)
	}
	out := make([]VersionRef, len(rows))
	for i, r := range rows {
		out[i] = VersionRef{ID: r.ID, EffectiveFrom: r.EffectiveFrom.Time}
	}
	return out, nil
}

func author(present bool, id pgtype.UUID, email, first, last string) *Author {
	if !present || !id.Valid {
		return nil
	}
	return &Author{ID: id.Bytes, Email: email, FirstName: first, LastName: last}
}

func tariffView(r dbgen.ListTariffVersionsRow, refs []VersionRef, now time.Time) TariffVersionView {
	v := r.TariffVersion
	return TariffVersionView{
		ID: v.ID, FirstHourCents: v.FirstHourCents, AdditionalHourCents: v.AdditionalHourCents,
		DailyCapCents: v.DailyCapCents, LostTicketCents: v.LostTicketCents, ReservationFeeCents: v.ReservationFeeCents,
		ExitGraceMinutes: int(v.ExitGraceMin), PostPaymentExitMinutes: int(v.PostPaymentExitMin),
		EffectiveFrom: v.EffectiveFrom.Time, CreatedAt: v.CreatedAt.Time,
		CreatedBy: author(r.AuthorPresent, r.AuthorID, r.AuthorEmail, r.AuthorFirstName, r.AuthorLastName),
		State:     VersionState(VersionRef{ID: v.ID, EffectiveFrom: v.EffectiveFrom.Time}, refs, now),
	}
}

func policyView(r dbgen.ListPolicyVersionsRow, refs []VersionRef, now time.Time) PolicyVersionView {
	v := r.PolicyVersion
	return PolicyVersionView{
		ID: v.ID, MaxReservablePct: int(v.MaxReservablePct), BookingHorizonDays: int(v.BookingHorizonDays),
		ArrivalGraceMin: int(v.ArrivalGraceMin), EarlyArrivalMin: int(v.EarlyArrivalMin),
		PaymentTimeoutMin: int(v.PaymentTimeoutMin), MaxActivePerUser: int(v.MaxActivePerUser), SlotMin: int(v.SlotMin),
		NoShowBlockThreshold: int(v.NoshowBlockThreshold), NoShowWindowDays: int(v.NoshowWindowDays),
		NoShowBlockDays: int(v.NoshowBlockDays), EffectiveFrom: v.EffectiveFrom.Time, CreatedAt: v.CreatedAt.Time,
		CreatedBy: author(r.AuthorPresent, r.AuthorID, r.AuthorEmail, r.AuthorFirstName, r.AuthorLastName),
		State:     VersionState(VersionRef{ID: v.ID, EffectiveFrom: v.EffectiveFrom.Time}, refs, now),
	}
}

// fieldDiff is one compared field: its JSON name and whether it differs.
type fieldDiff struct {
	name string
	diff bool
}

func names(fs []fieldDiff, all bool) []string {
	out := []string{}
	for _, f := range fs {
		if all || f.diff {
			out = append(out, f.name)
		}
	}
	return out
}

// tariffDiffs lists the tariff fields in the CheckTariff order.
func tariffDiffs(cur dbgen.TariffVersion, t Tariff) []fieldDiff {
	return []fieldDiff{
		{"first_hour_cents", cur.FirstHourCents != t.FirstHour},
		{"additional_hour_cents", cur.AdditionalHourCents != t.AdditionalHour},
		{"daily_cap_cents", cur.DailyCapCents != t.DailyCap},
		{"lost_ticket_cents", cur.LostTicketCents != t.LostTicket},
		{"reservation_fee_cents", cur.ReservationFeeCents != t.ReservationFee},
		{"exit_grace_minutes", cur.ExitGraceMin != minutes(t.ExitGrace)},
		{"post_payment_exit_minutes", cur.PostPaymentExitMin != minutes(t.PostPaymentExit)},
	}
}

func tariffChanged(cur dbgen.TariffVersion, t Tariff) []string {
	return names(tariffDiffs(cur, t), false)
}

// tariffFields is every tariff field: the changes when no version is in force.
func tariffFields() []string { return names(tariffDiffs(dbgen.TariffVersion{}, Tariff{}), true) }

// policyDiffs lists the policy fields in the CheckPolicy order.
func policyDiffs(cur dbgen.PolicyVersion, p PolicyValues) []fieldDiff {
	return []fieldDiff{
		{"max_reservable_pct", int(cur.MaxReservablePct) != p.MaxReservablePct},
		{"booking_horizon_days", int(cur.BookingHorizonDays) != p.BookingHorizonDays},
		{"arrival_grace_min", int(cur.ArrivalGraceMin) != p.ArrivalGraceMin},
		{"early_arrival_min", int(cur.EarlyArrivalMin) != p.EarlyArrivalMin},
		{"payment_timeout_min", int(cur.PaymentTimeoutMin) != p.PaymentTimeoutMin},
		{"max_active_per_user", int(cur.MaxActivePerUser) != p.MaxActivePerUser},
		{"slot_min", int(cur.SlotMin) != p.SlotMin},
		{"noshow_block_threshold", int(cur.NoshowBlockThreshold) != p.NoShowThreshold},
		{"noshow_window_days", int(cur.NoshowWindowDays) != p.NoShowWindowDays},
		{"noshow_block_days", int(cur.NoshowBlockDays) != p.NoShowBlockDays},
	}
}

func policyChanged(cur dbgen.PolicyVersion, p PolicyValues) []string {
	return names(policyDiffs(cur, p), false)
}

func policyFields() []string { return names(policyDiffs(dbgen.PolicyVersion{}, PolicyValues{}), true) }

func ts(t time.Time) pgtype.Timestamptz { return pgtype.Timestamptz{Time: t, Valid: true} }
