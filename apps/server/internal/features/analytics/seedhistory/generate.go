package seedhistory

import (
	"errors"
	"math"
	"math/rand/v2"
	"slices"
	"time"

	"github.com/XYZLZ/MyPark/apps/server/internal/features/tariffs"
)

// DefaultSeed is the fixed RNG seed of the history (A20), so every run
// produces the same plan.
const DefaultSeed uint64 = 20261126

// step is the gap between two occupancy snapshots.
const step = 5 * time.Minute

// defaultDrivers is the number of synthetic accounts (A19) used when an Input
// leaves Drivers at zero.
const defaultDrivers = 40

// Per-day reservation counts and the outcome mix, in percent (A20). The
// unpaid share is the remainder.
const (
	weekdayReservations = 15
	weekendReservations = 4
	pctCompleted        = 70
	pctCancelled        = 10
	pctNoShow           = 8
	noiseMax            = 0.03
)

// Outcome is how a seeded reservation ended. Every seeded reservation is
// terminal.
type Outcome string

// Reservation outcomes.
const (
	OutcomeCompleted     Outcome = "completed"
	OutcomeCancelled     Outcome = "cancelled_before_arrival"
	OutcomeNoShow        Outcome = "expired_no_show"
	OutcomeExpiredUnpaid Outcome = "expired_unpaid"
)

// Input drives Generate. Start and End are lot-local midnights, five-minute
// aligned; the plan covers [Start, End), and Generate rejects anything else.
// The policy windows (EarlyArrival, ArrivalGrace, PaymentTimeout) come from the
// policy version in force (A18) and must be positive: a zero is a caller
// error, never a silent default. A zero Drivers means 40. The reservation fee
// is Tariff.ReservationFee: the generator only decides when, not how much.
type Input struct {
	Start, End     time.Time
	Loc            *time.Location
	Capacity       int
	Tariff         tariffs.Tariff
	Drivers        int
	Seed           uint64
	EarlyArrival   time.Duration
	ArrivalGrace   time.Duration
	PaymentTimeout time.Duration
}

// validate rejects an Input the generator would turn into silently wrong rows.
func (in Input) validate() error {
	switch {
	case in.Loc == nil:
		return errors.New("seedhistory: Loc is required")
	case in.Capacity <= 0:
		return errors.New("seedhistory: Capacity must be positive")
	case in.EarlyArrival <= 0 || in.ArrivalGrace <= 0 || in.PaymentTimeout <= 0:
		return errors.New("seedhistory: the policy windows must be positive")
	case !localMidnight(in.Start, in.Loc) || !localMidnight(in.End, in.Loc):
		return errors.New("seedhistory: Start and End must be lot-local midnights")
	case !in.End.After(in.Start) || in.End.Sub(in.Start)%step != 0:
		return errors.New("seedhistory: End must be after Start by whole five-minute steps")
	}
	return nil
}

func localMidnight(t time.Time, loc *time.Location) bool {
	h, m, s := t.In(loc).Clock()
	return h == 0 && m == 0 && s == 0 && t.Nanosecond() == 0
}

// Plan is the generated history: rows ready to write, all terminal.
type Plan struct {
	Snapshots    []Snapshot
	Stays        []Stay
	Reservations []Reservation
}

// Snapshot is one occupancy_snapshots row.
type Snapshot struct {
	At                time.Time
	Occupied          int
	Available         int
	EffectiveHolds    int
	SensorOccupied    int
	Capacity          int
	EffectiveCapacity int
}

// Stay is one exited stay and its parking payment. Kind is "ticket" or
// "reservation"; ReservationIdx indexes Plan.Reservations, or is -1 for a
// ticket. A zero AmountCents means no payment row is written (A20). TicketHash
// is set only for a ticket (stays_ticket_hash_check) and is zero otherwise.
type Stay struct {
	Kind                                    string
	ReservationIdx                          int
	AcceptedAt, EnteredAt, PaidAt, ExitedAt time.Time
	AmountCents                             int64
	TicketHash                              [32]byte
}

// Reservation is one terminal reservation. The pointer times are nil when the
// reservation never reached that step. QRNonce is set exactly when
// ConfirmedAt is; Fingerprint when the fee was paid.
type Reservation struct {
	DriverIdx                                                     int
	ArrivalAt, WindowStart, WindowEnd, CreatedAt, PaymentDueAt    time.Time
	Outcome                                                       Outcome
	ConfirmedAt, CancelledAt, CheckedInAt, CompletedAt, ExpiredAt *time.Time
	FeePaidAt, RefundedAt                                         *time.Time
	Fingerprint                                                   [32]byte
	QRNonce                                                       [16]byte
}

type gen struct {
	in  Input
	rng *rand.Rand
	n   int // number of snapshots
}

// Generate builds the plan. It reads no clock and does no I/O: the same Input
// always yields the same Plan. Reservations come first, then the ticket stays
// that bring each bucket's occupancy to the noisy target (reservation stays
// count as occupied), then the snapshots are computed from the stays.
func Generate(in Input) (Plan, error) {
	if err := in.validate(); err != nil {
		return Plan{}, err
	}
	if in.Drivers <= 0 {
		in.Drivers = defaultDrivers
	}
	g := &gen{
		in:  in,
		rng: rand.New(rand.NewPCG(in.Seed, in.Seed)),
		n:   int(in.End.Sub(in.Start) / step),
	}
	reservations := g.reservations()
	resStays := g.reservationStays(reservations)
	tickets := g.tickets(g.occupancy(resStays))

	stays := slices.Concat(resStays, tickets)
	slices.SortStableFunc(stays, func(a, b Stay) int { return a.EnteredAt.Compare(b.EnteredAt) })
	return Plan{Snapshots: g.snapshots(stays, reservations), Stays: stays, Reservations: reservations}, nil
}

// secs returns a whole-second duration in [0, d).
func (g *gen) secs(d time.Duration) time.Duration {
	return time.Duration(g.rng.Int64N(max(1, int64(d/time.Second)))) * time.Second
}

func (g *gen) fill(b []byte) {
	for i := range b {
		b[i] = byte(g.rng.Uint32())
	}
}

func (g *gen) bucket(k int) time.Time { return g.in.Start.Add(time.Duration(k) * step) }

// ceilIdx is the index of the first snapshot at or after t, in [0, n].
func (g *gen) ceilIdx(t time.Time) int {
	d := t.Sub(g.in.Start)
	if d <= 0 {
		return 0
	}
	return min(g.n, int((d+step-1)/step))
}

func ptr(t time.Time) *time.Time { return &t }

// days lists the lot-local midnights of [Start, End).
func (g *gen) days() []time.Time {
	y, m, d := g.in.Start.In(g.in.Loc).Date()
	var out []time.Time
	for day := time.Date(y, m, d, 0, 0, 0, 0, g.in.Loc); day.Before(g.in.End); day = day.AddDate(0, 0, 1) {
		out = append(out, day)
	}
	return out
}

func (g *gen) reservations() []Reservation {
	var out []Reservation
	for _, day := range g.days() {
		n := weekdayReservations
		if isWeekend(day) {
			n = weekendReservations
		}
		for range n {
			out = append(out, g.newReservation(day))
		}
	}
	slices.SortStableFunc(out, func(a, b Reservation) int { return a.CreatedAt.Compare(b.CreatedAt) })

	// Exact quotas, shuffled, so the mix holds whatever the RNG does.
	outcomes := make([]Outcome, 0, len(out))
	for _, q := range []struct {
		o Outcome
		n int
	}{
		{OutcomeCompleted, len(out) * pctCompleted / 100},
		{OutcomeCancelled, len(out) * pctCancelled / 100},
		{OutcomeNoShow, len(out) * pctNoShow / 100},
	} {
		outcomes = slices.Concat(outcomes, slices.Repeat([]Outcome{q.o}, q.n))
	}
	outcomes = slices.Concat(outcomes, slices.Repeat([]Outcome{OutcomeExpiredUnpaid}, len(out)-len(outcomes)))
	g.rng.Shuffle(len(outcomes), func(i, j int) { outcomes[i], outcomes[j] = outcomes[j], outcomes[i] })
	for i := range out {
		out[i].Outcome = outcomes[i]
		g.timeline(&out[i])
	}
	return out
}

// newReservation creates a reservation on day: created between 06:00 and
// 14:00, arriving 30 to 180 minutes later (always after the payment deadline).
func (g *gen) newReservation(day time.Time) Reservation {
	created := day.Add(6*time.Hour + g.secs(8*time.Hour))
	lead := max(30*time.Minute+g.secs(150*time.Minute), g.in.PaymentTimeout+10*time.Minute)
	arrival := created.Add(lead).Truncate(step)
	if arrival.Before(created.Add(lead)) {
		arrival = arrival.Add(step)
	}
	return Reservation{
		DriverIdx:    g.rng.IntN(g.in.Drivers),
		ArrivalAt:    arrival,
		WindowStart:  arrival.Add(-g.in.EarlyArrival),
		WindowEnd:    arrival.Add(g.in.ArrivalGrace),
		CreatedAt:    created,
		PaymentDueAt: created.Add(g.in.PaymentTimeout),
	}
}

// timeline fills the times of a reservation from its outcome. A completed
// reservation's check-in and completion are set later, from its stay.
func (g *gen) timeline(r *Reservation) {
	if r.Outcome == OutcomeExpiredUnpaid {
		r.ExpiredAt = ptr(r.PaymentDueAt)
		return
	}
	confirmed := r.CreatedAt.Add(time.Second + g.secs(g.in.PaymentTimeout*8/10))
	r.ConfirmedAt, r.FeePaidAt = ptr(confirmed), ptr(confirmed)
	g.fill(r.QRNonce[:])
	g.fill(r.Fingerprint[:])
	switch r.Outcome {
	case OutcomeCancelled:
		latest := r.ArrivalAt.Add(-10 * time.Minute)
		cancelled := confirmed.Add(time.Second + g.secs(latest.Sub(confirmed)-time.Second))
		r.CancelledAt = ptr(cancelled)
		r.RefundedAt = ptr(cancelled.Add(30*time.Second + g.secs(4*time.Minute)))
	case OutcomeNoShow:
		r.ExpiredAt = ptr(r.WindowEnd)
	}
}

// reservationStays creates the stay of each completed reservation, entering
// inside its window, and records the check-in and completion on it.
func (g *gen) reservationStays(res []Reservation) []Stay {
	var out []Stay
	for i := range res {
		r := &res[i]
		if r.Outcome != OutcomeCompleted {
			continue
		}
		entered := r.ArrivalAt.Add(-10*time.Minute + g.secs(25*time.Minute))
		st := g.finish(Stay{
			Kind: string(tariffs.KindReservation), ReservationIdx: i,
			AcceptedAt: entered.Add(-10 * time.Second), EnteredAt: entered,
			ExitedAt: entered.Add(30*time.Minute + g.secs(210*time.Minute)),
		})
		r.CheckedInAt, r.CompletedAt = ptr(st.AcceptedAt), ptr(st.ExitedAt)
		out = append(out, st)
	}
	return out
}

// finish sets the payment time, the amount from the tariff and the hash of a
// stay whose enter and exit times are known. The driver pays 1 to 8 minutes
// before leaving, and never earlier than the tariff's post-payment exit window
// allows, so exit_deadline_at (PaidAt + window) is never before ExitedAt.
func (g *gen) finish(st Stay) Stay {
	lead := min(time.Minute+g.secs(7*time.Minute), st.ExitedAt.Sub(st.EnteredAt)/2)
	if w := g.in.Tariff.PostPaymentExit; w > 0 {
		lead = min(lead, w)
	}
	st.PaidAt = st.ExitedAt.Add(-lead)
	st.AmountCents, _ = tariffs.AmountDue(g.in.Tariff,
		tariffs.Stay{Kind: tariffs.StayKind(st.Kind), EnteredAt: st.EnteredAt}, st.PaidAt)
	if st.Kind == string(tariffs.KindTicket) {
		g.fill(st.TicketHash[:])
	}
	return st
}

// spells marks the snapshots of the full spells: one weekday per ISO week that
// has a weekday in range, held at capacity for 15 to 40 minutes around 11:00.
func (g *gen) spells() []bool {
	spell := make([]bool, g.n)
	byWeek := map[[2]int][]time.Time{}
	var order [][2]int
	for _, day := range g.days() {
		if isWeekend(day) {
			continue
		}
		y, w := day.ISOWeek()
		key := [2]int{y, w}
		if _, seen := byWeek[key]; !seen {
			order = append(order, key)
		}
		byWeek[key] = append(byWeek[key], day)
	}
	for _, key := range order {
		days := byWeek[key]
		day := days[g.rng.IntN(len(days))]
		length := 15*time.Minute + time.Duration(g.rng.IntN(6))*step
		start := day.Add(11*time.Hour - (length / 2).Truncate(step))
		for k := g.ceilIdx(start); k < g.ceilIdx(start.Add(length)); k++ {
			spell[k] = true
		}
	}
	return spell
}

// tickets creates the ticket stays so that, at each snapshot, the occupancy
// (tickets plus the reserved stays) equals the noisy target. Surplus cars
// leave oldest first; shortfalls enter during the preceding five minutes.
func (g *gen) tickets(reserved []int) []Stay {
	spell := g.spells()
	end := g.in.End.Add(-time.Second)
	var tickets []Stay
	var active []int // indexes into tickets, in order of entry
	noise := 0.0
	for k := range g.n {
		t := g.bucket(k)
		active = slices.DeleteFunc(active, func(i int) bool { return !tickets[i].ExitedAt.After(t) })
		noise = max(-noiseMax, min(noiseMax, 0.92*noise+(g.rng.Float64()*2-1)*0.012))
		want := g.in.Capacity
		if !spell[k] {
			frac := max(0, min(1, TargetOccupancy(t, g.in.Loc)+noise))
			want = int(math.Round(frac * float64(g.in.Capacity)))
		}
		want = max(0, want-reserved[k])

		for range want - len(active) {
			entered := t.Add(-g.secs(step))
			if entered.Before(g.in.Start) {
				entered = g.in.Start
			}
			stay := time.Duration(g.rng.ExpFloat64() * float64(100*time.Minute))
			stay = min(20*time.Minute+stay, 8*time.Hour).Truncate(time.Second)
			tickets = append(tickets, Stay{
				Kind: string(tariffs.KindTicket), ReservationIdx: -1,
				AcceptedAt: acceptedAt(g.in.Start, entered), EnteredAt: entered,
				ExitedAt: entered.Add(stay),
			})
			active = append(active, len(tickets)-1)
		}
		if excess := len(active) - want; excess > 0 {
			for _, i := range active[:excess] {
				tickets[i].ExitedAt = t.Add(-g.secs(step))
			}
			active = active[excess:]
		}
	}
	for _, i := range active {
		if tickets[i].ExitedAt.After(end) {
			tickets[i].ExitedAt = end
		}
	}
	for i := range tickets {
		tickets[i] = g.finish(tickets[i])
	}
	return tickets
}

// interval is [from, to) in time.
type interval struct{ from, to time.Time }

// count returns, per snapshot, how many intervals contain it.
func (g *gen) count(spans []interval) []int {
	diff := make([]int, g.n+1)
	for _, s := range spans {
		if a, b := g.ceilIdx(s.from), g.ceilIdx(s.to); a < b {
			diff[a]++
			diff[b]--
		}
	}
	out := make([]int, g.n)
	run := 0
	for k := range out {
		run += diff[k]
		out[k] = run
	}
	return out
}

func (g *gen) occupancy(stays []Stay) []int {
	spans := make([]interval, len(stays))
	for i, s := range stays {
		spans[i] = interval{s.EnteredAt, s.ExitedAt}
	}
	return g.count(spans)
}

// holds counts the confirmed reservations inside their window and not yet
// checked in, cancelled or expired (the live EffectiveHolds rule).
func (g *gen) holds(res []Reservation) []int {
	var spans []interval
	for _, r := range res {
		if r.ConfirmedAt == nil {
			continue
		}
		end := r.WindowEnd
		switch r.Outcome {
		case OutcomeCompleted:
			end = *r.CheckedInAt
		case OutcomeCancelled:
			end = *r.CancelledAt
		}
		spans = append(spans, interval{r.WindowStart, end})
	}
	return g.count(spans)
}

func (g *gen) snapshots(stays []Stay, res []Reservation) []Snapshot {
	occupied, holds := g.occupancy(stays), g.holds(res)
	out := make([]Snapshot, g.n)
	for k := range out {
		out[k] = Snapshot{
			At:                g.bucket(k),
			Occupied:          occupied[k],
			Available:         max(0, g.in.Capacity-occupied[k]-holds[k]),
			EffectiveHolds:    holds[k],
			SensorOccupied:    max(0, occupied[k]+g.rng.IntN(5)-2),
			Capacity:          g.in.Capacity,
			EffectiveCapacity: g.in.Capacity,
		}
	}
	return out
}

// acceptedAt is when the gate accepted a ticket: a few seconds before the
// car enters, never before the range starts.
func acceptedAt(start, entered time.Time) time.Time {
	if a := entered.Add(-5 * time.Second); a.After(start) {
		return a
	}
	return start
}
