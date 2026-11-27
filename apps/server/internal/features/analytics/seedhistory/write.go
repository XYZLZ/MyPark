package seedhistory

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/XYZLZ/MyPark/apps/server/internal/features/legal"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/tariffs"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database/dbgen"
)

// batchSize is how many rows one insert statement carries (A21).
const batchSize = 1000

// Result is what Seed did. Skipped is true when the marker driver already
// exists; the other fields are then zero.
type Result struct {
	Skipped                                           bool
	Start, End                                        time.Time
	Snapshots, Stays, Reservations, Payments, Refunds int
}

// Seed writes weeks of synthetic history for the lot in one transaction (A17).
//
// It skips when history+001@example.invalid exists or any payment has an
// idempotency key starting with hist:. Otherwise the range ends at
// today's lot-local midnight, or at the midnight of the first live snapshot's
// day when that is earlier, so the history never adds to a day the live job
// recorded. It reads the tariff and policy versions in force at now and
// references them; it never inserts a version row (A18). The rows are terminal,
// and the live state (lot_occupancy, slot loads, versions) is not touched.
func Seed(ctx context.Context, tx database.TxRunnerPort, lotID int64, weeks int, now time.Time, loc *time.Location) (Result, error) {
	if weeks <= 0 {
		return Result{}, errors.New("seedhistory: weeks must be positive")
	}
	if loc == nil {
		return Result{}, errors.New("seedhistory: a time zone is required")
	}
	var res Result
	err := tx.InTx(ctx, func(ctx context.Context) error {
		conn, err := database.MustTx(ctx)
		if err != nil {
			return err
		}
		res, err = seed(ctx, dbgen.New(conn), lotID, weeks, now, loc)
		return err
	})
	if err != nil {
		return Result{}, err
	}
	return res, nil
}

func seed(ctx context.Context, q *dbgen.Queries, lotID int64, weeks int, now time.Time, loc *time.Location) (Result, error) {
	present, err := q.HistoryMarkerExists(ctx)
	if err != nil {
		return Result{}, fmt.Errorf("seedhistory: marker: %w", err)
	}
	if present {
		return Result{Skipped: true}, nil
	}
	end, err := historyEnd(ctx, q, lotID, now, loc)
	if err != nil {
		return Result{}, err
	}
	start := end.AddDate(0, 0, -7*weeks)

	lot, err := q.GetAdminLot(ctx, lotID)
	if err != nil {
		return Result{}, fmt.Errorf("seedhistory: read lot: %w", err)
	}
	at := pgtype.Timestamptz{Time: now, Valid: true}
	tv, err := q.GetTariffVersionAt(ctx, dbgen.GetTariffVersionAtParams{LotID: lotID, At: at})
	if err != nil {
		return Result{}, fmt.Errorf("seedhistory: tariff in force: %w", err)
	}
	pv, err := q.GetPolicyVersionAt(ctx, dbgen.GetPolicyVersionAtParams{LotID: lotID, At: at})
	if err != nil {
		return Result{}, fmt.Errorf("seedhistory: policy in force: %w", err)
	}
	tariff := tariffs.Tariff{
		EffectiveFrom:   tv.EffectiveFrom.Time,
		FirstHour:       tv.FirstHourCents,
		AdditionalHour:  tv.AdditionalHourCents,
		DailyCap:        tv.DailyCapCents,
		LostTicket:      tv.LostTicketCents,
		ReservationFee:  tv.ReservationFeeCents,
		ExitGrace:       time.Duration(tv.ExitGraceMin) * time.Minute,
		PostPaymentExit: time.Duration(tv.PostPaymentExitMin) * time.Minute,
	}
	plan, err := Generate(Input{
		Start: start, End: end, Loc: loc, Capacity: int(lot.Capacity), Tariff: tariff,
		Drivers: driverCount, Seed: DefaultSeed,
		EarlyArrival:   time.Duration(pv.EarlyArrivalMin) * time.Minute,
		ArrivalGrace:   time.Duration(pv.ArrivalGraceMin) * time.Minute,
		PaymentTimeout: time.Duration(pv.PaymentTimeoutMin) * time.Minute,
	})
	if err != nil {
		return Result{}, err
	}

	w := &writer{
		q: q, lotID: lotID, tariff: tariff, tariffID: tv.ID, policyID: pv.ID, plan: plan,
	}
	if err := w.drivers(ctx, start); err != nil {
		return Result{}, err
	}
	if err := w.reservations(ctx); err != nil {
		return Result{}, err
	}
	if err := w.stays(ctx); err != nil {
		return Result{}, err
	}
	if err := w.payments(ctx); err != nil {
		return Result{}, err
	}
	if err := w.refunds(ctx); err != nil {
		return Result{}, err
	}
	if err := w.snapshots(ctx); err != nil {
		return Result{}, err
	}
	return Result{
		Start: start, End: end, Snapshots: w.nSnapshots, Stays: len(plan.Stays),
		Reservations: len(plan.Reservations), Payments: w.nPayments, Refunds: w.nRefunds,
	}, nil
}

// driverCount is the number of synthetic accounts (A19).
const driverCount = 40

// historyEnd is the earlier of today's lot-local midnight and the midnight of
// the day of the first live snapshot (A17).
func historyEnd(ctx context.Context, q *dbgen.Queries, lotID int64, now time.Time, loc *time.Location) (time.Time, error) {
	end := midnight(now, loc)
	first, err := q.EarliestSnapshotAt(ctx, lotID)
	if err != nil {
		return time.Time{}, fmt.Errorf("seedhistory: earliest snapshot: %w", err)
	}
	if first.Valid {
		if m := midnight(first.Time, loc); m.Before(end) {
			end = m
		}
	}
	return end, nil
}

func midnight(t time.Time, loc *time.Location) time.Time {
	y, m, d := t.In(loc).Date()
	return time.Date(y, m, d, 0, 0, 0, 0, loc)
}

// writer holds the ids assigned while the plan is written.
type writer struct {
	q        *dbgen.Queries
	lotID    int64
	tariff   tariffs.Tariff
	tariffID int64
	policyID int64
	plan     Plan

	userIDs    []int64
	vehicleIDs []int64
	resIDs     []int64
	stayIDs    []int64
	feePayIDs  map[int]int64 // reservation index -> its fee payment id

	nSnapshots, nPayments, nRefunds int
}

func ts(t time.Time) pgtype.Timestamptz { return pgtype.Timestamptz{Time: t, Valid: true} }

func tsp(t *time.Time) pgtype.Timestamptz {
	if t == nil {
		return pgtype.Timestamptz{}
	}
	return ts(*t)
}

// each calls fn over [lo, hi) windows of at most batchSize rows.
func each(n int, fn func(lo, hi int) error) error {
	for lo := 0; lo < n; lo += batchSize {
		if err := fn(lo, min(lo+batchSize, n)); err != nil {
			return err
		}
	}
	return nil
}

func (w *writer) drivers(ctx context.Context, at time.Time) error {
	for n := 1; n <= driverCount; n++ {
		id, err := w.q.InsertHistoryDriver(ctx, dbgen.InsertHistoryDriverParams{
			Email:        fmt.Sprintf("history+%03d@example.invalid", n),
			FirstName:    "Historial",
			LastName:     fmt.Sprintf("Conductor %03d", n),
			At:           ts(at),
			LegalVersion: pgtype.Text{String: legal.InitialVersion, Valid: true},
		})
		if err != nil {
			return fmt.Errorf("seedhistory: insert driver %d: %w", n, err)
		}
		vid, err := w.q.InsertHistoryVehicle(ctx, dbgen.InsertHistoryVehicleParams{
			OwnerID:         id,
			PlateNormalized: fmt.Sprintf("HST%03d", n),
			PlateDisplay:    fmt.Sprintf("HST-%03d", n),
			At:              ts(at),
		})
		if err != nil {
			return fmt.Errorf("seedhistory: insert vehicle %d: %w", n, err)
		}
		w.userIDs = append(w.userIDs, id)
		w.vehicleIDs = append(w.vehicleIDs, vid)
	}
	return nil
}

var reservationStatus = map[Outcome]string{
	OutcomeCompleted:     "completed",
	OutcomeCancelled:     "cancelled",
	OutcomeNoShow:        "expired_no_show",
	OutcomeExpiredUnpaid: "expired_unpaid",
}

// updatedAt is the last transition of a terminal reservation.
func updatedAt(r Reservation) time.Time {
	switch r.Outcome {
	case OutcomeCompleted:
		return *r.CompletedAt
	case OutcomeCancelled:
		return *r.CancelledAt
	default:
		return *r.ExpiredAt
	}
}

func (w *writer) reservations(ctx context.Context) error {
	res := w.plan.Reservations
	return each(len(res), func(lo, hi int) error {
		p := dbgen.InsertHistoryReservationsParams{
			LotID: w.lotID, FeeCents: w.tariff.ReservationFee, TariffVersionID: w.tariffID, PolicyVersionID: w.policyID,
		}
		for _, r := range res[lo:hi] {
			var qr []byte
			if r.ConfirmedAt != nil {
				qr = append(qr, r.QRNonce[:]...)
			}
			var by, reason string
			if r.Outcome == OutcomeCancelled {
				by, reason = "driver", "cancelled_before_arrival"
			}
			p.UserIds = append(p.UserIds, w.userIDs[r.DriverIdx])
			p.VehicleIds = append(p.VehicleIds, w.vehicleIDs[r.DriverIdx])
			p.ArrivalAts = append(p.ArrivalAts, ts(r.ArrivalAt))
			p.WindowStarts = append(p.WindowStarts, ts(r.WindowStart))
			p.WindowEnds = append(p.WindowEnds, ts(r.WindowEnd))
			p.Statuses = append(p.Statuses, reservationStatus[r.Outcome])
			p.QrNonces = append(p.QrNonces, qr)
			p.PaymentDueAts = append(p.PaymentDueAts, ts(r.PaymentDueAt))
			p.CreatedAts = append(p.CreatedAts, ts(r.CreatedAt))
			p.UpdatedAts = append(p.UpdatedAts, ts(updatedAt(r)))
			p.ConfirmedAts = append(p.ConfirmedAts, tsp(r.ConfirmedAt))
			p.CancelledAts = append(p.CancelledAts, tsp(r.CancelledAt))
			p.CancelledBys = append(p.CancelledBys, by)
			p.RefundReasons = append(p.RefundReasons, reason)
			p.CheckedInAts = append(p.CheckedInAts, tsp(r.CheckedInAt))
			p.CompletedAts = append(p.CompletedAts, tsp(r.CompletedAt))
			p.ExpiredAts = append(p.ExpiredAts, tsp(r.ExpiredAt))
		}
		ids, err := w.q.InsertHistoryReservations(ctx, p)
		if err != nil {
			return fmt.Errorf("seedhistory: insert reservations: %w", err)
		}
		if len(ids) != hi-lo {
			return fmt.Errorf("seedhistory: inserted %d reservations, want %d", len(ids), hi-lo)
		}
		w.resIDs = append(w.resIDs, ids...)
		return nil
	})
}

func (w *writer) stays(ctx context.Context) error {
	stays := w.plan.Stays
	return each(len(stays), func(lo, hi int) error {
		p := dbgen.InsertHistoryStaysParams{LotID: w.lotID, TariffVersionID: w.tariffID}
		for _, s := range stays[lo:hi] {
			// Only a ticket carries a hash; a reservation stay links its reservation.
			var hash []byte
			var resID int64
			if s.Kind == string(tariffs.KindTicket) {
				hash = append(hash, s.TicketHash[:]...)
			} else {
				resID = w.resIDs[s.ReservationIdx]
			}
			p.CredentialKinds = append(p.CredentialKinds, s.Kind)
			p.TicketCodeHashes = append(p.TicketCodeHashes, hash)
			p.AcceptedAts = append(p.AcceptedAts, ts(s.AcceptedAt))
			p.EnteredAts = append(p.EnteredAts, ts(s.EnteredAt))
			p.PaidAts = append(p.PaidAts, ts(s.PaidAt))
			p.ExitDeadlineAts = append(p.ExitDeadlineAts, ts(s.PaidAt.Add(w.tariff.PostPaymentExit)))
			p.ExitedAts = append(p.ExitedAts, ts(s.ExitedAt))
			p.ReservationIds = append(p.ReservationIds, resID)
		}
		ids, err := w.q.InsertHistoryStays(ctx, p)
		if err != nil {
			return fmt.Errorf("seedhistory: insert stays: %w", err)
		}
		if len(ids) != hi-lo {
			return fmt.Errorf("seedhistory: inserted %d stays, want %d", len(ids), hi-lo)
		}
		w.stayIDs = append(w.stayIDs, ids...)
		return nil
	})
}

// payment is one payments row before it is split into column arrays.
type payment struct {
	kind                           string
	reservationID, stayID, userID  int64
	method, status, key, clientKey string
	amount                         int64
	fingerprint                    []byte
	providerRef, brand, last4      string
	createdAt, succeededAt         time.Time
	refundedAt                     *time.Time
}

func (w *writer) insertPayments(ctx context.Context, rows []payment) (map[string]int64, error) {
	out := make(map[string]int64, len(rows))
	err := each(len(rows), func(lo, hi int) error {
		var p dbgen.InsertHistoryPaymentsParams
		for _, r := range rows[lo:hi] {
			p.Kinds = append(p.Kinds, r.kind)
			p.ReservationIds = append(p.ReservationIds, r.reservationID)
			p.StayIds = append(p.StayIds, r.stayID)
			p.UserIds = append(p.UserIds, r.userID)
			p.Methods = append(p.Methods, r.method)
			p.AmountCents = append(p.AmountCents, r.amount)
			p.Statuses = append(p.Statuses, r.status)
			p.IdempotencyKeys = append(p.IdempotencyKeys, r.key)
			p.ClientKeys = append(p.ClientKeys, r.clientKey)
			p.RequestFingerprints = append(p.RequestFingerprints, r.fingerprint)
			p.ProviderRefs = append(p.ProviderRefs, r.providerRef)
			p.CardBrands = append(p.CardBrands, r.brand)
			p.CardLast4s = append(p.CardLast4s, r.last4)
			p.CreatedAts = append(p.CreatedAts, ts(r.createdAt))
			p.SucceededAts = append(p.SucceededAts, ts(r.succeededAt))
			p.RefundedAts = append(p.RefundedAts, tsp(r.refundedAt))
		}
		ids, err := w.q.InsertHistoryPayments(ctx, p)
		if err != nil {
			return fmt.Errorf("seedhistory: insert payments: %w", err)
		}
		if len(ids) != hi-lo {
			return fmt.Errorf("seedhistory: inserted %d payments, want %d", len(ids), hi-lo)
		}
		for _, r := range ids {
			out[r.IdempotencyKey] = r.ID
		}
		return nil
	})
	return out, err
}

// payments writes the reservation fees (succeeded, or refunded for a
// cancelled reservation) and then the parking payments (cash). Fee idempotency
// keys are hist:fee:<n> and parking keys hist:stay:<n> (A20); no
// sim_gateway_charges rows exist.
func (w *writer) payments(ctx context.Context) error {
	var fees []payment
	for i, r := range w.plan.Reservations {
		if r.FeePaidAt == nil {
			continue
		}
		n := i + 1
		fee := payment{
			kind: "reservation_fee", reservationID: w.resIDs[i], userID: w.userIDs[r.DriverIdx],
			method: "gateway_sim", status: "succeeded", amount: w.tariff.ReservationFee,
			key: fmt.Sprintf("hist:fee:%d", n), clientKey: fmt.Sprintf("hist-%06d", n),
			fingerprint: append([]byte(nil), r.Fingerprint[:]...), providerRef: fmt.Sprintf("hist:%d", n),
			brand: "visa", last4: "4242", createdAt: *r.FeePaidAt, succeededAt: *r.FeePaidAt,
		}
		if r.Outcome == OutcomeCancelled {
			fee.status, fee.refundedAt = "refunded", r.RefundedAt
		}
		fees = append(fees, fee)
	}
	ids, err := w.insertPayments(ctx, fees)
	if err != nil {
		return err
	}
	// Mapped back by idempotency key, not by the order RETURNING gives.
	w.feePayIDs = make(map[int]int64, len(ids))
	for i := range w.plan.Reservations {
		if id, ok := ids[fmt.Sprintf("hist:fee:%d", i+1)]; ok {
			w.feePayIDs[i] = id
		}
	}

	var parking []payment
	for i, s := range w.plan.Stays {
		if s.AmountCents == 0 {
			continue // within grace: no payment row (A20)
		}
		parking = append(parking, payment{
			kind: "parking_fee", stayID: w.stayIDs[i], method: "cash", status: "succeeded",
			amount: s.AmountCents, key: fmt.Sprintf("hist:stay:%d", i+1),
			createdAt: s.PaidAt, succeededAt: s.PaidAt,
		})
	}
	if _, err := w.insertPayments(ctx, parking); err != nil {
		return err
	}
	w.nPayments = len(fees) + len(parking)
	return nil
}

func (w *writer) refunds(ctx context.Context) error {
	var idx []int
	for i, r := range w.plan.Reservations {
		if r.Outcome == OutcomeCancelled {
			idx = append(idx, i)
		}
	}
	err := each(len(idx), func(lo, hi int) error {
		var p dbgen.InsertHistoryRefundsParams
		for _, i := range idx[lo:hi] {
			r := w.plan.Reservations[i]
			p.PaymentIds = append(p.PaymentIds, w.feePayIDs[i])
			p.AmountCents = append(p.AmountCents, w.tariff.ReservationFee)
			p.IdempotencyKeys = append(p.IdempotencyKeys, fmt.Sprintf("refund:hist:%d", i+1))
			p.ProviderRefs = append(p.ProviderRefs, fmt.Sprintf("hist:refund:%d", i+1))
			p.CreatedAts = append(p.CreatedAts, ts(*r.CancelledAt))
			p.SucceededAts = append(p.SucceededAts, ts(*r.RefundedAt))
		}
		ids, err := w.q.InsertHistoryRefunds(ctx, p)
		if err != nil {
			return fmt.Errorf("seedhistory: insert refunds: %w", err)
		}
		if len(ids) != hi-lo {
			return fmt.Errorf("seedhistory: inserted %d refunds, want %d", len(ids), hi-lo)
		}
		return nil
	})
	w.nRefunds = len(idx)
	return err
}

func (w *writer) snapshots(ctx context.Context) error {
	snaps := w.plan.Snapshots
	return each(len(snaps), func(lo, hi int) error {
		p := dbgen.InsertHistorySnapshotsParams{LotID: w.lotID}
		for _, s := range snaps[lo:hi] {
			p.CapturedAts = append(p.CapturedAts, ts(s.At))
			p.Occupied = append(p.Occupied, int32(s.Occupied))
			p.Available = append(p.Available, int32(s.Available))
			p.EffectiveHolds = append(p.EffectiveHolds, int32(s.EffectiveHolds))
			p.SensorOccupied = append(p.SensorOccupied, int32(s.SensorOccupied))
			p.Capacities = append(p.Capacities, int32(s.Capacity))
			p.EffectiveCapacities = append(p.EffectiveCapacities, int32(s.EffectiveCapacity))
		}
		n, err := w.q.InsertHistorySnapshots(ctx, p)
		if err != nil {
			return fmt.Errorf("seedhistory: insert snapshots: %w", err)
		}
		w.nSnapshots += int(n)
		return nil
	})
}
