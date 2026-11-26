package seedhistory_test

import (
	"reflect"
	"testing"
	"time"

	"github.com/XYZLZ/MyPark/apps/server/internal/features/analytics"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/analytics/seedhistory"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/tariffs"
)

const capacity = 280

var loc = time.FixedZone("AST", -4*60*60)

func testInput() seedhistory.Input {
	return seedhistory.Input{
		Start:          time.Date(2026, 10, 1, 0, 0, 0, 0, loc),
		End:            time.Date(2026, 11, 26, 0, 0, 0, 0, loc),
		Loc:            loc,
		Capacity:       capacity,
		Tariff:         tariffs.DefaultTariff(),
		Drivers:        40,
		Seed:           seedhistory.DefaultSeed,
		EarlyArrival:   15 * time.Minute,
		ArrivalGrace:   20 * time.Minute,
		PaymentTimeout: 10 * time.Minute,
	}
}

// plan is generated once: Generate is pure, so every test reads the same plan.
var plan = mustGenerate(testInput())

func mustGenerate(in seedhistory.Input) seedhistory.Plan {
	p, err := seedhistory.Generate(in)
	if err != nil {
		panic(err)
	}
	return p
}

func isWeekend(t time.Time) bool {
	d := t.In(loc).Weekday()
	return d == time.Saturday || d == time.Sunday
}

func TestGenerate_Deterministic(t *testing.T) {
	again := mustGenerate(testInput())
	if !reflect.DeepEqual(plan, again) {
		t.Fatal("two runs with the same input differ")
	}
	in := testInput()
	in.Seed++
	if reflect.DeepEqual(plan, mustGenerate(in)) {
		t.Fatal("a different seed produced the same plan")
	}
}

func TestGenerate_SnapshotCount(t *testing.T) {
	in := testInput()
	if len(plan.Snapshots) != 56*288 {
		t.Fatalf("snapshots = %d, want %d", len(plan.Snapshots), 56*288)
	}
	for i, s := range plan.Snapshots {
		if want := in.Start.Add(time.Duration(i) * 5 * time.Minute); !s.At.Equal(want) {
			t.Fatalf("snapshot %d at %v, want %v", i, s.At, want)
		}
		if s.At.Before(in.Start) || !s.At.Before(in.End) {
			t.Fatalf("snapshot %d at %v outside [Start, End)", i, s.At)
		}
		if s.Capacity != capacity || s.EffectiveCapacity != capacity {
			t.Fatalf("snapshot %d capacity = %d/%d", i, s.Capacity, s.EffectiveCapacity)
		}
	}
}

func TestGenerate_WeekdayPeakAboveWeekend(t *testing.T) {
	var wdSum, weSum float64
	var wdN, weN int
	for _, s := range plan.Snapshots {
		if h := s.At.In(loc).Hour(); h < 10 || h >= 14 {
			continue
		}
		f := float64(s.Occupied) / capacity
		if isWeekend(s.At) {
			weSum += f
			weN++
		} else {
			wdSum += f
			wdN++
		}
	}
	if m := wdSum / float64(wdN); m < 0.85 || m > 1.0 {
		t.Errorf("weekday peak mean = %.3f, want [0.85, 1.0]", m)
	}
	if m := weSum / float64(weN); m < 0.30 || m > 0.50 {
		t.Errorf("weekend peak mean = %.3f, want [0.30, 0.50]", m)
	}
}

func TestGenerate_FullRunEachWeek(t *testing.T) {
	type week struct{ y, w int }
	zero := map[week][]time.Time{}
	weeks := map[week]bool{}
	for _, s := range plan.Snapshots {
		y, w := s.At.In(loc).ISOWeek()
		weeks[week{y, w}] = true
		if s.Available == 0 {
			zero[week{y, w}] = append(zero[week{y, w}], s.At)
		}
	}
	if len(weeks) != 9 {
		t.Fatalf("ISO weeks in range = %d, want 9", len(weeks))
	}
	for wk := range weeks {
		if n := analytics.CountFullRuns(zero[wk]); n < 1 {
			t.Errorf("ISO week %d-%d has no full run", wk.y, wk.w)
		}
	}
}

func TestGenerate_FullSpellLength(t *testing.T) {
	// A spell is 15-40 minutes: a run of 3 to 8 snapshots. Only the chosen
	// weekday of each week fills up, so a weekend never does.
	var run int
	for _, s := range plan.Snapshots {
		if s.Available == 0 {
			if isWeekend(s.At) {
				t.Fatalf("lot full on a weekend at %v", s.At)
			}
			run++
			continue
		}
		if run > 0 && (run < 3 || run > 8) {
			t.Errorf("full run of %d snapshots before %v, want 3..8", run, s.At)
		}
		run = 0
	}
}

func TestGenerate_SnapshotsMatchStays(t *testing.T) {
	// Sweep the stays against a sample of snapshots (every 23rd), which keeps
	// the check independent of the generator's own sweep.
	for i := 0; i < len(plan.Snapshots); i += 23 {
		s := plan.Snapshots[i]
		n := 0
		for _, st := range plan.Stays {
			if !st.EnteredAt.After(s.At) && s.At.Before(st.ExitedAt) {
				n++
			}
		}
		if s.Occupied != n {
			t.Fatalf("at %v occupied = %d, stays inside = %d", s.At, s.Occupied, n)
		}
		if want := max(0, capacity-s.Occupied-s.EffectiveHolds); s.Available != want {
			t.Fatalf("at %v available = %d, want %d", s.At, s.Available, want)
		}
		if d := s.SensorOccupied - s.Occupied; d < -2 || d > 2 || s.SensorOccupied < 0 {
			t.Fatalf("at %v sensor = %d, occupied = %d", s.At, s.SensorOccupied, s.Occupied)
		}
	}
}

func TestGenerate_HoldsMatchReservations(t *testing.T) {
	// A hold is a confirmed reservation inside its window and not yet
	// checked in, cancelled or expired.
	holdEnd := func(r seedhistory.Reservation) time.Time {
		switch r.Outcome {
		case seedhistory.OutcomeCompleted:
			return *r.CheckedInAt
		case seedhistory.OutcomeCancelled:
			return *r.CancelledAt
		default:
			return r.WindowEnd
		}
	}
	for i := 0; i < len(plan.Snapshots); i += 7 {
		s := plan.Snapshots[i]
		n := 0
		for _, r := range plan.Reservations {
			if r.ConfirmedAt != nil && !r.WindowStart.After(s.At) && s.At.Before(holdEnd(r)) {
				n++
			}
		}
		if s.EffectiveHolds != n {
			t.Fatalf("at %v holds = %d, want %d", s.At, s.EffectiveHolds, n)
		}
	}
}

func TestGenerate_AllTerminal(t *testing.T) {
	in := testInput()
	for i, st := range plan.Stays {
		if !st.ExitedAt.Before(in.End) || !st.ExitedAt.After(st.EnteredAt) {
			t.Fatalf("stay %d exits at %v (entered %v)", i, st.ExitedAt, st.EnteredAt)
		}
		if st.EnteredAt.Before(in.Start) || st.AcceptedAt.After(st.EnteredAt) || st.AcceptedAt.Before(in.Start) {
			t.Fatalf("stay %d accepted %v entered %v", i, st.AcceptedAt, st.EnteredAt)
		}
		if !st.PaidAt.After(st.EnteredAt) || st.PaidAt.After(st.ExitedAt) || st.ExitedAt.Sub(st.PaidAt) > 15*time.Minute {
			t.Fatalf("stay %d paid %v entered %v exited %v", i, st.PaidAt, st.EnteredAt, st.ExitedAt)
		}
	}
	for i, r := range plan.Reservations {
		if !r.WindowEnd.Before(in.End) {
			t.Fatalf("reservation %d window ends %v", i, r.WindowEnd)
		}
		if r.ArrivalAt.Minute()%5 != 0 || r.ArrivalAt.Second() != 0 {
			t.Fatalf("reservation %d arrival %v not 5-minute aligned", i, r.ArrivalAt)
		}
		if !r.WindowStart.Equal(r.ArrivalAt.Add(-15*time.Minute)) || !r.WindowEnd.Equal(r.ArrivalAt.Add(20*time.Minute)) {
			t.Fatalf("reservation %d window %v..%v for arrival %v", i, r.WindowStart, r.WindowEnd, r.ArrivalAt)
		}
		if !r.PaymentDueAt.Equal(r.CreatedAt.Add(10 * time.Minute)) {
			t.Fatalf("reservation %d payment due %v", i, r.PaymentDueAt)
		}
		if r.CreatedAt.Before(in.Start) || r.DriverIdx < 0 || r.DriverIdx >= 40 {
			t.Fatalf("reservation %d created %v driver %d", i, r.CreatedAt, r.DriverIdx)
		}
		switch r.Outcome {
		case seedhistory.OutcomeExpiredUnpaid:
			if r.ConfirmedAt != nil || r.FeePaidAt != nil || r.RefundedAt != nil || r.ExpiredAt == nil || !r.ExpiredAt.Equal(r.PaymentDueAt) {
				t.Fatalf("unpaid reservation %d: %+v", i, r)
			}
			if r.QRNonce != [16]byte{} {
				t.Fatalf("unpaid reservation %d has a QR nonce", i)
			}
		case seedhistory.OutcomeCancelled:
			if r.FeePaidAt == nil || r.CancelledAt == nil || r.RefundedAt == nil || !r.RefundedAt.After(*r.FeePaidAt) || !r.CancelledAt.Before(r.ArrivalAt) || !r.CancelledAt.After(*r.ConfirmedAt) {
				t.Fatalf("cancelled reservation %d: %+v", i, r)
			}
		case seedhistory.OutcomeNoShow:
			if r.FeePaidAt == nil || r.ExpiredAt == nil || !r.ExpiredAt.Equal(r.WindowEnd) || r.RefundedAt != nil || r.CheckedInAt != nil {
				t.Fatalf("no-show reservation %d: %+v", i, r)
			}
		case seedhistory.OutcomeCompleted:
			if r.FeePaidAt == nil || r.CheckedInAt == nil || r.CompletedAt == nil || r.RefundedAt != nil {
				t.Fatalf("completed reservation %d: %+v", i, r)
			}
		default:
			t.Fatalf("reservation %d has outcome %q", i, r.Outcome)
		}
		if r.ConfirmedAt != nil {
			if r.QRNonce == [16]byte{} || r.Fingerprint == [32]byte{} || !r.ConfirmedAt.Before(r.PaymentDueAt) || !r.ConfirmedAt.After(r.CreatedAt) || !r.FeePaidAt.Equal(*r.ConfirmedAt) {
				t.Fatalf("confirmed reservation %d: %+v", i, r)
			}
		}
	}
}

func TestGenerate_ReservationsPerDay(t *testing.T) {
	perDay := map[string]int{}
	for _, r := range plan.Reservations {
		perDay[r.CreatedAt.In(loc).Format("2006-01-02")]++
	}
	if len(perDay) != 56 {
		t.Fatalf("days with reservations = %d, want 56", len(perDay))
	}
	for day, n := range perDay {
		d, _ := time.ParseInLocation("2006-01-02", day, loc)
		want := 15
		if isWeekend(d) {
			want = 4
		}
		if n != want {
			t.Errorf("%s: %d reservations, want %d", day, n, want)
		}
	}
}

func TestGenerate_OutcomeMix(t *testing.T) {
	count := map[seedhistory.Outcome]int{}
	for _, r := range plan.Reservations {
		count[r.Outcome]++
	}
	total := float64(len(plan.Reservations))
	for outcome, bounds := range map[seedhistory.Outcome][2]float64{
		seedhistory.OutcomeCompleted:     {65, 75},
		seedhistory.OutcomeCancelled:     {7, 13},
		seedhistory.OutcomeNoShow:        {5, 11},
		seedhistory.OutcomeExpiredUnpaid: {9, 15},
	} {
		if p := 100 * float64(count[outcome]) / total; p < bounds[0] || p > bounds[1] {
			t.Errorf("%s = %.1f%%, want [%.0f, %.0f]", outcome, p, bounds[0], bounds[1])
		}
	}
}

func TestGenerate_FeesFromTariff(t *testing.T) {
	in := testInput()
	perReservation := map[int]int{}
	for i, st := range plan.Stays {
		kind := tariffs.KindTicket
		switch st.Kind {
		case "ticket":
			if st.ReservationIdx != -1 {
				t.Fatalf("ticket stay %d has reservation %d", i, st.ReservationIdx)
			}
		case "reservation":
			kind = tariffs.KindReservation
			perReservation[st.ReservationIdx]++
			r := plan.Reservations[st.ReservationIdx]
			if st.EnteredAt.Before(r.WindowStart) || !st.EnteredAt.Before(r.WindowEnd) {
				t.Fatalf("reservation stay %d enters %v outside %v..%v", i, st.EnteredAt, r.WindowStart, r.WindowEnd)
			}
			if r.CheckedInAt == nil || !r.CheckedInAt.Equal(st.AcceptedAt) || !r.CompletedAt.Equal(st.ExitedAt) {
				t.Fatalf("reservation stay %d does not match its reservation", i)
			}
		default:
			t.Fatalf("stay %d kind %q", i, st.Kind)
		}
		want, _ := tariffs.AmountDue(in.Tariff, tariffs.Stay{Kind: kind, EnteredAt: st.EnteredAt}, st.PaidAt)
		if st.AmountCents != want {
			t.Fatalf("stay %d amount = %d, want %d", i, st.AmountCents, want)
		}
	}
	for i, r := range plan.Reservations {
		want := 0
		if r.Outcome == seedhistory.OutcomeCompleted {
			want = 1
		}
		if perReservation[i] != want {
			t.Errorf("reservation %d (%s) has %d stays, want %d", i, r.Outcome, perReservation[i], want)
		}
	}
}

func TestGenerate_UniqueHashesAndOrder(t *testing.T) {
	seen := map[[32]byte]bool{}
	for i, st := range plan.Stays {
		if st.Kind == "ticket" {
			if seen[st.TicketHash] || st.TicketHash == [32]byte{} {
				t.Fatalf("stay %d has a zero or repeated ticket hash", i)
			}
			seen[st.TicketHash] = true
		}
		if i > 0 && st.EnteredAt.Before(plan.Stays[i-1].EnteredAt) {
			t.Fatalf("stays not sorted by EnteredAt at %d", i)
		}
	}
	for i := 1; i < len(plan.Reservations); i++ {
		if plan.Reservations[i].CreatedAt.Before(plan.Reservations[i-1].CreatedAt) {
			t.Fatalf("reservations not sorted by CreatedAt at %d", i)
		}
	}
}

func TestGenerate_OnlyTicketStaysCarryAHash(t *testing.T) {
	var tickets, reserved int
	for i, st := range plan.Stays {
		switch st.Kind {
		case "ticket":
			tickets++
		case "reservation":
			reserved++
			if st.TicketHash != [32]byte{} {
				t.Fatalf("reservation stay %d carries a ticket hash (stays_ticket_hash_check)", i)
			}
		}
	}
	if tickets == 0 || reserved == 0 {
		t.Fatalf("tickets = %d, reservation stays = %d, want both", tickets, reserved)
	}
}

func TestGenerate_ExitsInsidePostPaymentWindow(t *testing.T) {
	in := testInput()
	in.Tariff.PostPaymentExit = 2 * time.Minute
	p := mustGenerate(in)
	for i, st := range p.Stays {
		if lag := st.ExitedAt.Sub(st.PaidAt); lag <= 0 || lag > 2*time.Minute {
			t.Fatalf("stay %d exits %v after payment, want within 2m", i, lag)
		}
	}
}

func TestGenerate_DefaultDriversAndRejectedInput(t *testing.T) {
	in := testInput()
	in.End = in.Start.Add(48 * time.Hour)
	in.Drivers = 0
	p := mustGenerate(in)
	if len(p.Snapshots) != 2*288 || len(p.Reservations) != 30 {
		t.Fatalf("snapshots=%d reservations=%d", len(p.Snapshots), len(p.Reservations))
	}
	for name, mutate := range map[string]func(*seedhistory.Input){
		"zero early arrival":   func(in *seedhistory.Input) { in.EarlyArrival = 0 },
		"zero arrival grace":   func(in *seedhistory.Input) { in.ArrivalGrace = 0 },
		"negative timeout":     func(in *seedhistory.Input) { in.PaymentTimeout = -time.Minute },
		"start not a midnight": func(in *seedhistory.Input) { in.Start = in.Start.Add(time.Hour) },
		"end not a midnight":   func(in *seedhistory.Input) { in.End = in.End.Add(5 * time.Minute) },
		"end before start":     func(in *seedhistory.Input) { in.End = in.Start },
		"nil location":         func(in *seedhistory.Input) { in.Loc = nil },
		"zero capacity":        func(in *seedhistory.Input) { in.Capacity = 0 },
	} {
		bad := testInput()
		mutate(&bad)
		if _, err := seedhistory.Generate(bad); err == nil {
			t.Errorf("%s: Generate returned no error", name)
		}
	}
}

func TestTargetOccupancy(t *testing.T) {
	at := func(day, h, m int) time.Time { return time.Date(2026, 10, day, h, m, 0, 0, loc) }
	cases := []struct {
		name string
		at   time.Time
		want float64
	}{
		{"weekday night", at(1, 3, 0), 0.15},
		{"weekday peak", at(1, 12, 0), 0.90},
		{"weekday 19:00", at(1, 19, 0), 0.20},
		{"weekday ramp midpoint", at(1, 8, 0), 0.525},
		{"weekend peak", at(3, 12, 0), 0.40},
		{"weekend night", at(3, 2, 0), 0.12},
	}
	for _, c := range cases {
		if got := seedhistory.TargetOccupancy(c.at, loc); got < c.want-1e-9 || got > c.want+1e-9 {
			t.Errorf("%s: %.4f, want %.4f", c.name, got, c.want)
		}
	}
	if got := seedhistory.TargetOccupancy(at(1, 12, 0).UTC(), loc); got != 0.90 {
		t.Errorf("a UTC instant must read in the lot zone: %.4f", got)
	}
}
