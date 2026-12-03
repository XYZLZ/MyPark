// Package demo prepares the review and compose databases for the project
// demo: a guarded full reset and the pre-staged demo states. It is
// only ever run by cmd/seed, as the table owner, and never by the API.
package demo

import "time"

// Account is a demo account: who they are and, for a driver, their plate.
type Account struct {
	Email, FirstName, LastName, Plate string
}

// The seeded accounts (plan D4). Each part of the demo has its own driver, so
// no part can hit reservation.active_exists. All are active, verified and
// share the SEED_DEMO_PASSWORD.
var (
	// Driver is part 1's fallback driver. She has no reservation.
	Driver = Account{Email: "ana.demo@mypark.test", FirstName: "Ana", LastName: "Demo", Plate: "A100001"}
	// NoShowDriver owns the pre-staged no-show reservation. His account is
	// also the marker of a finished states seed.
	NoShowDriver = Account{Email: "luis.demo@mypark.test", FirstName: "Luis", LastName: "Demo", Plate: "A100002"}
	// EventDriver books the event reservation after the reset (plan D8).
	EventDriver = Account{Email: "carla.demo@mypark.test", FirstName: "Carla", LastName: "Demo", Plate: "A100003"}
	// Attendant is the staff desk attendant, already accepted, bound to the
	// demo place. He has no plate.
	Attendant = Account{Email: "encargado.demo@mypark.test", FirstName: "Pedro", LastName: "Encargado"}
)

const (
	// TicketCode is the pre-staged ticket's plain code, shown as
	// DEM0-PA1D-EX1T-0001. It is a dev-only constant, as DevSeedAdminPassword
	// is: only its hash is stored.
	TicketCode = "DEM0PA1DEX1T0001"
	// TicketEnteredBefore is how long before the reset the ticket car
	// entered. At 16 hours the daily cap applies, so it owes a flat RD$400.00
	// from the reset until 8 hours after it (plan D7).
	TicketEnteredBefore = 16 * time.Hour
	// NoShowArrivalBefore is how long before the reset (rounded down to the
	// 5-minute slot) the no-show reservation's arrival was.
	NoShowArrivalBefore = 30 * time.Minute

	// PlaceName, PlaceAddress and PlaceCapacity describe the overflow place
	// the attendant works at.
	PlaceName     = "Parqueo Plaza Colonial"
	PlaceAddress  = "Calle Isabel la Católica 10, Zona Colonial, Santo Domingo"
	PlaceCapacity = 2
)
