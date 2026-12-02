package main

import (
	"context"
	"crypto/rand"
	"go/ast"
	"go/parser"
	"go/token"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/XYZLZ/MyPark/apps/server/internal/config"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/authz"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/errcodes"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/legal"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/ratelimit"
	"github.com/XYZLZ/MyPark/apps/server/internal/testsupport"
	"github.com/XYZLZ/MyPark/apps/server/internal/transport/http/router"
)

// matrixEntry says how to call one route. build returns a request whose body
// and path are valid for the route; the runner adds the bearer token. owned
// marks routes addressed at a resource of the owner (vehicles/{id}).
type matrixEntry struct {
	build func(f *fixture) *http.Request
	owned bool
	// reservation seeds a confirmed reservation of the owner (f.reservationID)
	// before the run; notFound is the code of the owned 404 (default: a vehicle).
	reservation bool
	// unpaid seeds the reservation as pending_payment (still payable) instead of confirmed.
	unpaid bool
	// payment seeds the reservation and a succeeded fee payment of the owner (f.paymentID).
	payment  bool
	notFound errcodes.Code
}

func vehiclePath(f *fixture) string { return "/v1/vehicles/" + f.vehicleID.String() }

func reservationPath(f *fixture) string { return "/v1/reservations/" + f.reservationID.String() }

func paymentPath(f *fixture) string { return "/v1/payments/" + f.paymentID.String() }

// seedReservation gives the owner a confirmed reservation of its vehicle (or a
// payable pending_payment one when unpaid), with the arrival an hour ahead,
// straight into the database.
func (f *fixture) seedReservation(unpaid bool) {
	f.env.t.Helper()
	lotID := testsupport.SeedPilotLot(f.env.t, f.env.db)
	now := f.env.clk.Now()
	err := f.env.db.Super.QueryRow(f.env.t.Context(),
		`insert into reservations (user_id, vehicle_id, lot_id, arrival_at, hold_window, status, fee_cents,
		                           tariff_version_id, policy_version_id, payment_due_at, created_at, updated_at,
		                           confirmed_at, qr_nonce)
		 select $1, v.id, $2, $3::timestamptz, tstzrange($3::timestamptz - interval '15 minutes', $3::timestamptz + interval '20 minutes', '[)'),
		        case when $6 then 'pending_payment' else 'confirmed' end, 15000,
		        (select id from tariff_versions where lot_id = $2 order by effective_from desc limit 1),
		        (select id from policy_versions where lot_id = $2 order by effective_from desc limit 1),
		        case when $6 then $4::timestamptz + interval '10 minutes' else $4::timestamptz end, $4::timestamptz, $4::timestamptz,
		        case when $6 then null else $4::timestamptz end, case when $6 then null else decode(md5(random()::text), 'hex') end
		 from vehicles v where v.public_id = $5
		 returning public_id`,
		f.owner.userID, lotID, now.Add(time.Hour), now, f.vehicleID, unpaid).Scan(&f.reservationID)
	if err != nil {
		f.env.t.Fatalf("seed fixture reservation: %v", err)
	}
}

// holdSlots gives the seeded reservation its slot holds, as a created one has.
func (f *fixture) holdSlots() {
	f.env.t.Helper()
	_, err := f.env.db.Super.Exec(f.env.t.Context(),
		`insert into reservation_slot_loads (lot_id, slot_start, held)
		 select r.lot_id, s, 1 from reservations r,
		   generate_series(lower(r.hold_window), upper(r.hold_window) - interval '5 minutes', interval '5 minutes') s
		 where r.public_id = $1
		 on conflict (lot_id, slot_start) do update set held = 1`, f.reservationID)
	if err != nil {
		f.env.t.Fatalf("hold slots: %v", err)
	}
}

// pilotLotPublicID seeds the pilot lot (idempotent) and returns its public id.
func pilotLotPublicID(f *fixture) string {
	f.env.t.Helper()
	lotID := testsupport.SeedPilotLot(f.env.t, f.env.db)
	var pub uuid.UUID
	if err := f.env.db.App.QueryRow(f.env.t.Context(), "select public_id from lots where id = $1", lotID).Scan(&pub); err != nil {
		f.env.t.Fatal(err)
	}
	return pub.String()
}

const streamPattern = "GET /v1/lots/{id}/availability/stream"

// streamReq builds a stream request that ends after 200 ms, so a stream
// served into a ResponseRecorder returns instead of running forever.
func streamReq(path string) *http.Request {
	ctx, cancel := context.WithTimeout(context.Background(), 200*time.Millisecond)
	time.AfterFunc(time.Second, cancel)
	return httptest.NewRequestWithContext(ctx, http.MethodGet, path, nil)
}

// matrix has one entry per route pattern of the registry. TestAuthzMatrix
// fails for a registered route that is missing here.
var matrix = map[string]matrixEntry{
	"GET /v1/legal/current": {build: func(*fixture) *http.Request { return jsonReq("GET", "/v1/legal/current", nil) }},

	"GET /v1/lots": {build: func(*fixture) *http.Request { return jsonReq("GET", "/v1/lots", nil) }},
	"GET /v1/lots/{id}": {build: func(*fixture) *http.Request {
		return jsonReq("GET", "/v1/lots/"+uuid.NewString(), nil)
	}},
	"GET /v1/lots/{id}/availability": {build: func(*fixture) *http.Request {
		return jsonReq("GET", "/v1/lots/"+uuid.NewString()+"/availability", nil)
	}},
	"GET /v1/lots/{id}/spaces": {build: func(*fixture) *http.Request {
		return jsonReq("GET", "/v1/lots/"+uuid.NewString()+"/spaces", nil)
	}},
	"GET /v1/lots/{id}/tariff": {build: func(*fixture) *http.Request {
		return jsonReq("GET", "/v1/lots/"+uuid.NewString()+"/tariff", nil)
	}},
	streamPattern: {build: func(*fixture) *http.Request {
		return streamReq("/v1/lots/" + uuid.NewString() + "/availability/stream")
	}},

	"POST /v1/auth/register": {build: func(f *fixture) *http.Request {
		return jsonReq("POST", "/v1/auth/register", map[string]any{
			"email": f.email(), "password": "Zx9!kelp-orbit", "first_name": "Ana", "last_name": "Perez",
			"accepted_terms_version": legal.InitialVersion, "accepted_privacy_version": legal.InitialVersion,
		})
	}},
	"POST /v1/auth/verify": {build: func(f *fixture) *http.Request {
		return jsonReq("POST", "/v1/auth/verify", map[string]any{"email": f.email(), "code": "123456"})
	}},
	"POST /v1/auth/verify/resend": {build: func(f *fixture) *http.Request {
		return jsonReq("POST", "/v1/auth/verify/resend", map[string]any{"email": f.email()})
	}},
	"POST /v1/auth/password/forgot": {build: func(f *fixture) *http.Request {
		return jsonReq("POST", "/v1/auth/password/forgot", map[string]any{"email": f.email()})
	}},
	"POST /v1/auth/password/reset": {build: func(f *fixture) *http.Request {
		return jsonReq("POST", "/v1/auth/password/reset",
			map[string]any{"email": f.email(), "code": "123456", "new_password": "Qw8#plum-harbor"})
	}},
	"POST /v1/auth/invitations/accept": {build: func(f *fixture) *http.Request {
		return jsonReq("POST", "/v1/auth/invitations/accept",
			map[string]any{"email": f.email(), "code": "123456", "password": "Qw8#plum-harbor"})
	}},
	"POST /v1/auth/login": {build: func(f *fixture) *http.Request {
		return jsonReq("POST", "/v1/auth/login",
			map[string]any{"email": f.email(), "password": "Zx9!kelp-orbit", "client_kind": "web"})
	}},
	"POST /v1/auth/refresh": {build: func(*fixture) *http.Request {
		return jsonReq("POST", "/v1/auth/refresh", map[string]any{"refresh_token": "not-a-real-token"})
	}},
	"POST /v1/auth/logout":     {build: func(*fixture) *http.Request { return jsonReq("POST", "/v1/auth/logout", nil) }},
	"POST /v1/auth/logout-all": {build: func(*fixture) *http.Request { return jsonReq("POST", "/v1/auth/logout-all", nil) }},

	"GET /v1/me": {build: func(*fixture) *http.Request { return jsonReq("GET", "/v1/me", nil) }},
	"PATCH /v1/me": {build: func(*fixture) *http.Request {
		return jsonReq("PATCH", "/v1/me", map[string]any{"first_name": "Renamed"})
	}},
	"DELETE /v1/me": {build: func(*fixture) *http.Request {
		return jsonReq("DELETE", "/v1/me", map[string]any{"password": fixturePassword})
	}},
	"POST /v1/me/legal-acceptance": {build: func(*fixture) *http.Request {
		return jsonReq("POST", "/v1/me/legal-acceptance",
			map[string]any{"terms_version": legal.InitialVersion, "privacy_version": legal.InitialVersion})
	}},

	"GET /v1/vehicles": {build: func(*fixture) *http.Request { return jsonReq("GET", "/v1/vehicles", nil) }},
	"POST /v1/vehicles": {build: func(f *fixture) *http.Request {
		return jsonReq("POST", "/v1/vehicles", map[string]any{
			"plate": "NEW" + uuid.NewString()[:6], "make": "Honda", "model": "Civic", "color": "Red",
		})
	}},
	"GET /v1/vehicles/{id}": {owned: true, build: func(f *fixture) *http.Request {
		return jsonReq("GET", vehiclePath(f), nil)
	}},
	"PATCH /v1/vehicles/{id}": {owned: true, build: func(f *fixture) *http.Request {
		return jsonReq("PATCH", vehiclePath(f), map[string]any{"color": "Green"})
	}},
	"DELETE /v1/vehicles/{id}": {owned: true, build: func(f *fixture) *http.Request {
		return jsonReq("DELETE", vehiclePath(f), nil)
	}},

	"POST /v1/reservations/quote": {build: func(f *fixture) *http.Request {
		return jsonReq("POST", "/v1/reservations/quote", map[string]any{
			"lot_id": pilotLotPublicID(f), "arrival_at": "2026-11-21T15:00:00Z",
		})
	}},
	// The vehicle belongs to the owner: another driver's id is a 404 like a missing one.
	"POST /v1/reservations": {owned: true, build: func(f *fixture) *http.Request {
		return jsonReq("POST", "/v1/reservations", map[string]any{
			"lot_id": pilotLotPublicID(f), "vehicle_id": f.vehicleID.String(), "arrival_at": "2026-11-21T15:00:00Z",
		})
	}},

	"GET /v1/reservations": {build: func(*fixture) *http.Request { return jsonReq("GET", "/v1/reservations", nil) }},
	"GET /v1/reservations/{id}": {owned: true, reservation: true, notFound: errcodes.ReservationNotFound,
		build: func(f *fixture) *http.Request { return jsonReq("GET", reservationPath(f), nil) }},
	// The same vehicle is a no-op 200; another driver reaches the reservation lookup first.
	"PATCH /v1/reservations/{id}": {owned: true, reservation: true, notFound: errcodes.ReservationNotFound,
		build: func(f *fixture) *http.Request {
			return jsonReq("PATCH", reservationPath(f), map[string]any{"vehicle_id": f.vehicleID.String()})
		}},
	// The owner pays a payable reservation with the simulator's success card.
	"POST /v1/reservations/{id}/pay": {owned: true, reservation: true, unpaid: true, notFound: errcodes.ReservationNotFound,
		build: func(f *fixture) *http.Request {
			req := jsonReq("POST", reservationPath(f)+"/pay", map[string]any{
				"card_number": "4242 4242 4242 4242", "exp_month": 12, "exp_year": 2030, "cvc": "123",
			})
			req.Header.Set("Idempotency-Key", "matrix-key-0001")
			return req
		}},
	// The owner cancels a payable (pending_payment) reservation, whose slots the
	// seed row does not hold, so the build holds them first.
	"POST /v1/reservations/{id}/cancel": {owned: true, reservation: true, unpaid: true, notFound: errcodes.ReservationNotFound,
		build: func(f *fixture) *http.Request {
			f.holdSlots()
			return jsonReq("POST", reservationPath(f)+"/cancel", nil)
		}},
	"GET /v1/reservations/{id}/qr": {owned: true, reservation: true, notFound: errcodes.ReservationNotFound,
		build: func(f *fixture) *http.Request { return jsonReq("GET", reservationPath(f)+"/qr", nil) }},

	"GET /v1/payments": {build: func(*fixture) *http.Request { return jsonReq("GET", "/v1/payments", nil) }},
	"GET /v1/payments/{id}": {owned: true, payment: true, notFound: errcodes.PaymentNotFound,
		build: func(f *fixture) *http.Request { return jsonReq("GET", paymentPath(f), nil) }},

	"GET /v1/admin/admins": {build: func(*fixture) *http.Request { return jsonReq("GET", "/v1/admin/admins", nil) }},

	// Unsigned: the user rows carry at most a bearer, which a device route
	// ignores. The device principals are signed in deviceRows.
	"POST /v1/devices/events": {build: func(*fixture) *http.Request {
		return jsonReq("POST", "/v1/devices/events", map[string]any{
			"event_id": uuid.NewString(), "type": "heartbeat", "occurred_at": "2026-11-20T11:59:59Z", "payload": map[string]any{},
		})
	}},
	"POST /v1/admin/admins": {build: func(f *fixture) *http.Request {
		return jsonReq("POST", "/v1/admin/admins",
			map[string]any{"email": f.email(), "first_name": "New", "last_name": "Admin"})
	}},
	// The admin lot endpoints act on the pilot lot, which the matrix env does not seed.
	"GET /v1/admin/lot": {build: func(f *fixture) *http.Request {
		testsupport.SeedPilotLot(f.env.t, f.env.db)
		return jsonReq("GET", "/v1/admin/lot", nil)
	}},
	"PATCH /v1/admin/lot": {build: func(f *fixture) *http.Request {
		testsupport.SeedPilotLot(f.env.t, f.env.db)
		return jsonReq("PATCH", "/v1/admin/lot", updateBody(nil))
	}},
	"GET /v1/admin/lot/closures": {build: func(f *fixture) *http.Request {
		testsupport.SeedPilotLot(f.env.t, f.env.db)
		return jsonReq("GET", "/v1/admin/lot/closures", nil)
	}},
	// Far in the future: the fixtures' reservations are near now.
	"POST /v1/admin/lot/closures": {build: func(f *fixture) *http.Request {
		testsupport.SeedPilotLot(f.env.t, f.env.db)
		return jsonReq("POST", "/v1/admin/lot/closures", map[string]any{
			"starts_at": f.env.clk.Now().AddDate(2, 0, 0).Format(time.RFC3339), "reason": "Mantenimiento",
			"ends_at": f.env.clk.Now().AddDate(2, 0, 0).Add(time.Hour).Format(time.RFC3339),
		})
	}},
	"POST /v1/admin/lot/closures/{id}/end": {build: func(f *fixture) *http.Request {
		id := matrixClosure(f, "Matrix active closure", f.env.clk.Now().Add(-time.Minute), f.env.clk.Now().Add(time.Hour))
		return jsonReq("POST", "/v1/admin/lot/closures/"+id+"/end", map[string]any{"reason": "Reabrir"})
	}},
	"POST /v1/admin/lot/closures/{id}/cancel": {build: func(f *fixture) *http.Request {
		start := f.env.clk.Now().AddDate(3, 0, 0)
		id := matrixClosure(f, "Matrix upcoming closure", start, start.Add(time.Hour))
		return jsonReq("POST", "/v1/admin/lot/closures/"+id+"/cancel", map[string]any{"reason": "Ya no cerramos"})
	}},
	"GET /v1/admin/reservations": {build: func(f *fixture) *http.Request {
		testsupport.SeedPilotLot(f.env.t, f.env.db)
		return jsonReq("GET", "/v1/admin/reservations", nil)
	}},
	"GET /v1/admin/reservations/{id}": {reservation: true, build: func(f *fixture) *http.Request {
		return jsonReq("GET", "/v1/admin/reservations/"+f.reservationID.String(), nil)
	}},
	// A payable seed row has no fee to check, but its slots must be held, as
	// for the driver cancel.
	"POST /v1/admin/reservations/{id}/cancel": {reservation: true, unpaid: true, build: func(f *fixture) *http.Request {
		f.holdSlots()
		return jsonReq("POST", "/v1/admin/reservations/"+f.reservationID.String()+"/cancel",
			map[string]any{"reason": "Cliente lo pidió", "refund": "none"})
	}},
	"POST /v1/admin/reservations/{id}/arrival-exceptions": {reservation: true, build: func(f *fixture) *http.Request {
		// Eligible: confirmed, the 5-minute-aligned window closed 20 minutes ago, arrival inside 2 hours.
		if _, err := f.env.db.Super.Exec(f.env.t.Context(),
			`update reservations set arrival_at = to_timestamp(floor(extract(epoch from $2::timestamptz) / 300) * 300) - interval '40 minutes',
			        hold_window = tstzrange(to_timestamp(floor(extract(epoch from $2::timestamptz) / 300) * 300) - interval '55 minutes',
			                                to_timestamp(floor(extract(epoch from $2::timestamptz) / 300) * 300) - interval '20 minutes', '[)')
			 where public_id = $1`, f.reservationID, f.env.clk.Now()); err != nil {
			f.env.t.Fatal(err)
		}
		f.holdSlots()
		return jsonReq("POST", "/v1/admin/reservations/"+f.reservationID.String()+"/arrival-exceptions",
			map[string]any{"reason": "Cliente lo pidió"})
	}},
	"GET /v1/admin/desk/history": {build: func(f *fixture) *http.Request {
		testsupport.SeedPilotLot(f.env.t, f.env.db)
		return jsonReq("GET", "/v1/admin/desk/history", nil)
	}},
	"GET /v1/admin/arrival-exceptions": {build: func(f *fixture) *http.Request {
		testsupport.SeedPilotLot(f.env.t, f.env.db)
		return jsonReq("GET", "/v1/admin/arrival-exceptions", nil)
	}},
	"POST /v1/admin/desk/tickets": {build: func(f *fixture) *http.Request {
		testsupport.SeedPilotLot(f.env.t, f.env.db)
		return jsonReq("POST", "/v1/admin/desk/tickets",
			map[string]any{"plate": "A123456", "delivery": "print", "reason": "Cliente sin reserva"})
	}},
	"POST /v1/admin/desk/overflow-passes": {build: func(f *fixture) *http.Request {
		return jsonReq("POST", "/v1/admin/desk/overflow-passes",
			map[string]any{"place_id": matrixPlace(f), "plate": "A123456", "delivery": "print", "reason": "Matrix pass"})
	}},
	"GET /v1/admin/overflow-places/{id}/passes": {build: func(f *fixture) *http.Request {
		return jsonReq("GET", "/v1/admin/overflow-places/"+matrixPlace(f)+"/passes", nil)
	}},
	"POST /v1/admin/overflow-passes/{id}/void": {build: func(f *fixture) *http.Request {
		return jsonReq("POST", "/v1/admin/overflow-passes/"+matrixPass(f)+"/void", map[string]any{"reason": "Matrix void"})
	}},
	"GET /v1/admin/tariffs": {build: func(f *fixture) *http.Request {
		testsupport.SeedPilotLot(f.env.t, f.env.db)
		return jsonReq("GET", "/v1/admin/tariffs", nil)
	}},
	"POST /v1/admin/tariffs": {build: func(f *fixture) *http.Request {
		testsupport.SeedPilotLot(f.env.t, f.env.db)
		return jsonReq("POST", "/v1/admin/tariffs", tariffBody(nil))
	}},
	"GET /v1/admin/devices": {build: func(f *fixture) *http.Request {
		testsupport.SeedPilotLot(f.env.t, f.env.db)
		return jsonReq("GET", "/v1/admin/devices", nil)
	}},
	"POST /v1/admin/devices": {build: func(f *fixture) *http.Request {
		testsupport.SeedPilotLot(f.env.t, f.env.db)
		return jsonReq("POST", "/v1/admin/devices", map[string]any{"kind": "podium", "name": "matrix-" + uuid.NewString()[:8], "reason": "Matrix check"})
	}},
	"POST /v1/admin/devices/{id}/rotate-key": {build: func(f *fixture) *http.Request {
		d := testsupport.NewTestDevice(f.env.t, f.env.db, f.env.d.sealer, testsupport.SeedPilotLot(f.env.t, f.env.db), authz.DevicePodium)
		return jsonReq("POST", "/v1/admin/devices/"+d.PublicID.String()+"/rotate-key", map[string]any{"reason": "Matrix check"})
	}},
	"POST /v1/admin/devices/{id}/disable": {build: func(f *fixture) *http.Request {
		d := testsupport.NewTestDevice(f.env.t, f.env.db, f.env.d.sealer, testsupport.SeedPilotLot(f.env.t, f.env.db), authz.DevicePodium)
		return jsonReq("POST", "/v1/admin/devices/"+d.PublicID.String()+"/disable", map[string]any{"reason": "Matrix check"})
	}},
	"GET /v1/admin/employee-cards": {build: func(f *fixture) *http.Request {
		testsupport.SeedPilotLot(f.env.t, f.env.db)
		return jsonReq("GET", "/v1/admin/employee-cards", nil)
	}},
	"POST /v1/admin/employee-cards": {build: func(f *fixture) *http.Request {
		testsupport.SeedPilotLot(f.env.t, f.env.db)
		return jsonReq("POST", "/v1/admin/employee-cards", map[string]any{
			"card_uid": strings.ReplaceAll(uuid.NewString(), "-", "")[:16], "holder_name": "Matrix", "employee_code": "MX-1", "reason": "Matrix check"})
	}},
	"POST /v1/admin/employee-cards/{id}/revoke": {build: func(f *fixture) *http.Request {
		return jsonReq("POST", "/v1/admin/employee-cards/"+seedMatrixCard(f)+"/revoke", map[string]any{"reason": "Matrix check"})
	}},
	"GET /v1/admin/employee-cards/{id}/stays": {build: func(f *fixture) *http.Request {
		return jsonReq("GET", "/v1/admin/employee-cards/"+seedMatrixCard(f)+"/stays", nil)
	}},
	"GET /v1/admin/users": {build: func(*fixture) *http.Request { return jsonReq("GET", "/v1/admin/users", nil) }},
	"GET /v1/admin/users/{id}": {build: func(f *fixture) *http.Request {
		testsupport.SeedPilotLot(f.env.t, f.env.db)
		return jsonReq("GET", "/v1/admin/users/"+f.owner.public.String(), nil)
	}},
	"POST /v1/admin/users/{id}/suspend": {build: func(f *fixture) *http.Request {
		testsupport.SeedPilotLot(f.env.t, f.env.db)
		// A target of its own: the suspension revokes its sessions.
		target := f.env.mint(userSpec{role: authz.RoleDriver, status: "active", legalOK: true})
		return jsonReq("POST", "/v1/admin/users/"+target.public.String()+"/suspend", map[string]any{"reason": "Matrix check"})
	}},
	"POST /v1/admin/users/{id}/reactivate": {build: func(f *fixture) *http.Request {
		testsupport.SeedPilotLot(f.env.t, f.env.db)
		target := f.env.mint(userSpec{role: authz.RoleDriver, status: "suspended", legalOK: true})
		return jsonReq("POST", "/v1/admin/users/"+target.public.String()+"/reactivate", map[string]any{"reason": "Matrix check"})
	}},
	"GET /v1/admin/policies": {build: func(f *fixture) *http.Request {
		testsupport.SeedPilotLot(f.env.t, f.env.db)
		return jsonReq("GET", "/v1/admin/policies", nil)
	}},
	"POST /v1/admin/policies": {build: func(f *fixture) *http.Request {
		testsupport.SeedPilotLot(f.env.t, f.env.db)
		return jsonReq("POST", "/v1/admin/policies", policyBody(nil))
	}},
	"GET /v1/admin/spaces": {build: func(f *fixture) *http.Request {
		testsupport.SeedPilotLot(f.env.t, f.env.db)
		return jsonReq("GET", "/v1/admin/spaces", nil)
	}},
	"POST /v1/admin/spaces/{code}/out-of-service": {build: func(f *fixture) *http.Request {
		testsupport.SeedPilotLot(f.env.t, f.env.db)
		return jsonReq("POST", "/v1/admin/spaces/E010/out-of-service", map[string]any{"reason": "Sensor fault"})
	}},
	"POST /v1/admin/spaces/{code}/in-service": {build: func(f *fixture) *http.Request {
		testsupport.SeedPilotLot(f.env.t, f.env.db)
		return jsonReq("POST", "/v1/admin/spaces/E010/in-service", map[string]any{"reason": "Sensor fixed"})
	}},
	"POST /v1/admin/spaces": {build: func(f *fixture) *http.Request {
		block := matrixSeededBlock(f, "N4", "B")
		return jsonReq("POST", "/v1/admin/spaces", map[string]any{"code": "MZ1", "block_id": block, "kind": "standard", "reason": "Matrix space"})
	}},
	"PATCH /v1/admin/spaces/{code}": {build: func(f *fixture) *http.Request {
		block := matrixSeededBlock(f, "N1", "B")
		return jsonReq("PATCH", "/v1/admin/spaces/E010", map[string]any{"block_id": block, "kind": "accessible", "reason": "Matrix edit"})
	}},
	"POST /v1/admin/spaces/{code}/retire": {build: func(f *fixture) *http.Request {
		testsupport.SeedPilotLot(f.env.t, f.env.db)
		return jsonReq("POST", "/v1/admin/spaces/E020/retire", map[string]any{"reason": "Matrix retire"})
	}},
	"GET /v1/admin/levels": {build: func(f *fixture) *http.Request {
		testsupport.SeedPilotLot(f.env.t, f.env.db)
		return jsonReq("GET", "/v1/admin/levels", nil)
	}},
	"POST /v1/admin/levels": {build: func(f *fixture) *http.Request {
		testsupport.SeedPilotLot(f.env.t, f.env.db)
		return jsonReq("POST", "/v1/admin/levels", map[string]any{"code": "MX", "name": "Matrix", "sort": 9, "reason": "Matrix level"})
	}},
	"PATCH /v1/admin/levels/{id}": {build: func(f *fixture) *http.Request {
		level, _ := matrixLayout(f)
		return jsonReq("PATCH", "/v1/admin/levels/"+level, map[string]any{"name": "Matrix 2", "sort": 9, "reason": "Matrix edit"})
	}},
	"POST /v1/admin/levels/{id}/retire": {build: func(f *fixture) *http.Request {
		level, _ := matrixLayout(f)
		return jsonReq("POST", "/v1/admin/levels/"+level+"/retire", map[string]any{"reason": "Matrix retire"})
	}},
	"POST /v1/admin/blocks": {build: func(f *fixture) *http.Request {
		level, _ := matrixLayout(f)
		return jsonReq("POST", "/v1/admin/blocks", map[string]any{"level_id": level, "code": "MY", "name": "Matrix", "sort": 9, "reason": "Matrix block"})
	}},
	"PATCH /v1/admin/blocks/{id}": {build: func(f *fixture) *http.Request {
		_, block := matrixLayout(f)
		return jsonReq("PATCH", "/v1/admin/blocks/"+block, map[string]any{"name": "Matrix 2", "sort": 9, "reason": "Matrix edit"})
	}},
	"POST /v1/admin/blocks/{id}/retire": {build: func(f *fixture) *http.Request {
		_, block := matrixLayout(f)
		return jsonReq("POST", "/v1/admin/blocks/"+block+"/retire", map[string]any{"reason": "Matrix retire"})
	}},
	"GET /v1/admin/overflow-places": {build: func(f *fixture) *http.Request {
		testsupport.SeedPilotLot(f.env.t, f.env.db)
		return jsonReq("GET", "/v1/admin/overflow-places", nil)
	}},
	"POST /v1/admin/overflow-places": {build: func(f *fixture) *http.Request {
		testsupport.SeedPilotLot(f.env.t, f.env.db)
		return jsonReq("POST", "/v1/admin/overflow-places", map[string]any{
			"name": "Matrix created", "address": "Calle Matrix 1", "capacity": 10, "active": true, "reason": "Matrix place"})
	}},
	"PATCH /v1/admin/overflow-places/{id}": {build: func(f *fixture) *http.Request {
		id := matrixPlace(f)
		return jsonReq("PATCH", "/v1/admin/overflow-places/"+id, map[string]any{
			"name": "Matrix place", "address": "Calle Matrix 2", "capacity": 10, "active": true, "reason": "Matrix edit"})
	}},
	"POST /v1/admin/overflow-places/{id}/retire": {build: func(f *fixture) *http.Request {
		id := matrixPlace(f)
		return jsonReq("POST", "/v1/admin/overflow-places/"+id+"/retire", map[string]any{"reason": "Matrix retire"})
	}},
	"GET /v1/admin/overflow-places/{id}/attendants": {build: func(f *fixture) *http.Request {
		return jsonReq("GET", "/v1/admin/overflow-places/"+matrixPlace(f)+"/attendants", nil)
	}},
	"POST /v1/admin/overflow-places/{id}/attendants": {build: func(f *fixture) *http.Request {
		return jsonReq("POST", "/v1/admin/overflow-places/"+matrixPlace(f)+"/attendants", map[string]any{
			"email": "matrix-invitee@example.test", "first_name": "Mia", "last_name": "Matrix", "reason": "Matrix invite"})
	}},
	"POST /v1/admin/attendants/{id}/revoke": {build: func(f *fixture) *http.Request {
		// A separate attendant: revoking the fixture's own would suspend it for the later rows.
		_, victim := testsupport.SeedAttendant(f.env.t, f.env.db, testsupport.SeedPilotLot(f.env.t, f.env.db), "", f.env.clk.Now(), nil)
		return jsonReq("POST", "/v1/admin/attendants/"+victim.PublicID.String()+"/revoke", map[string]any{"reason": "Matrix revoke"})
	}},
	"GET /v1/attendant/me": {build: func(f *fixture) *http.Request {
		return jsonReq("GET", "/v1/attendant/me", nil)
	}},
	"POST /v1/attendant/passes/scan": {build: func(f *fixture) *http.Request {
		return jsonReq("POST", "/v1/attendant/passes/scan", map[string]any{"code": "MPPASS:0000-0000-0000-0000"})
	}},
	"POST /v1/attendant/passes/{id}/check-in": {build: func(f *fixture) *http.Request {
		return jsonReq("POST", "/v1/attendant/passes/"+matrixAttendantPass(f, "issued")+"/check-in", nil)
	}},
	"POST /v1/attendant/passes/{id}/check-out": {build: func(f *fixture) *http.Request {
		return jsonReq("POST", "/v1/attendant/passes/"+matrixAttendantPass(f, "inside")+"/check-out", nil)
	}},
	"GET /v1/admin/dashboard": {build: func(f *fixture) *http.Request {
		testsupport.SeedPilotLot(f.env.t, f.env.db)
		return jsonReq("GET", "/v1/admin/dashboard", nil)
	}},
	"GET /v1/admin/analytics/occupancy": {build: func(f *fixture) *http.Request {
		testsupport.SeedPilotLot(f.env.t, f.env.db)
		return jsonReq("GET", "/v1/admin/analytics/occupancy", nil)
	}},
	"GET /v1/admin/analytics/occupancy.csv": {build: func(f *fixture) *http.Request {
		testsupport.SeedPilotLot(f.env.t, f.env.db)
		return jsonReq("GET", "/v1/admin/analytics/occupancy.csv", nil)
	}},
	"GET /v1/admin/analytics/heatmap": {build: func(f *fixture) *http.Request {
		testsupport.SeedPilotLot(f.env.t, f.env.db)
		return jsonReq("GET", "/v1/admin/analytics/heatmap", nil)
	}},
	"GET /v1/admin/analytics/heatmap.csv": {build: func(f *fixture) *http.Request {
		testsupport.SeedPilotLot(f.env.t, f.env.db)
		return jsonReq("GET", "/v1/admin/analytics/heatmap.csv", nil)
	}},
	"GET /v1/admin/analytics/peaks": {build: func(f *fixture) *http.Request {
		testsupport.SeedPilotLot(f.env.t, f.env.db)
		return jsonReq("GET", "/v1/admin/analytics/peaks", nil)
	}},
	"GET /v1/admin/analytics/peaks.csv": {build: func(f *fixture) *http.Request {
		testsupport.SeedPilotLot(f.env.t, f.env.db)
		return jsonReq("GET", "/v1/admin/analytics/peaks.csv", nil)
	}},
	"GET /v1/admin/analytics/reservations": {build: func(f *fixture) *http.Request {
		testsupport.SeedPilotLot(f.env.t, f.env.db)
		return jsonReq("GET", "/v1/admin/analytics/reservations", nil)
	}},
	"GET /v1/admin/analytics/reservations.csv": {build: func(f *fixture) *http.Request {
		testsupport.SeedPilotLot(f.env.t, f.env.db)
		return jsonReq("GET", "/v1/admin/analytics/reservations.csv", nil)
	}},
	"GET /v1/admin/analytics/revenue": {build: func(f *fixture) *http.Request {
		testsupport.SeedPilotLot(f.env.t, f.env.db)
		return jsonReq("GET", "/v1/admin/analytics/revenue", nil)
	}},
	"GET /v1/admin/analytics/revenue.csv": {build: func(f *fixture) *http.Request {
		testsupport.SeedPilotLot(f.env.t, f.env.db)
		return jsonReq("GET", "/v1/admin/analytics/revenue.csv", nil)
	}},
	"GET /v1/admin/stream": {build: func(f *fixture) *http.Request {
		testsupport.SeedPilotLot(f.env.t, f.env.db)
		return streamReq("/v1/admin/stream")
	}},
	"GET /v1/admin/stays": {build: func(f *fixture) *http.Request {
		testsupport.SeedPilotLot(f.env.t, f.env.db)
		return jsonReq("GET", "/v1/admin/stays", nil)
	}},
	"GET /v1/admin/stays/{id}": {build: func(f *fixture) *http.Request {
		return jsonReq("GET", "/v1/admin/stays/"+matrixStay(f, "view"), nil)
	}},
	// Each mutation has its own active ticket stay: only the admin row changes it.
	"POST /v1/admin/stays/{id}/lost-ticket": {build: func(f *fixture) *http.Request {
		return jsonReq("POST", "/v1/admin/stays/"+matrixStay(f, "lost")+"/lost-ticket", map[string]any{"reason": "Ticket perdido"})
	}},
	"POST /v1/admin/stays/{id}/force-close": {build: func(f *fixture) *http.Request {
		return jsonReq("POST", "/v1/admin/stays/"+matrixStay(f, "close")+"/force-close", map[string]any{"reason": "Cierre manual"})
	}},
	"GET /v1/admin/reconciliation": {build: func(f *fixture) *http.Request {
		testsupport.SeedPilotLot(f.env.t, f.env.db)
		return jsonReq("GET", "/v1/admin/reconciliation", nil)
	}},
	"GET /v1/admin/reconciliation/{id}": {build: func(f *fixture) *http.Request {
		return jsonReq("GET", "/v1/admin/reconciliation/"+matrixAlert(f, "stay_overrun"), nil)
	}},
	"POST /v1/admin/reconciliation/{id}/resolve": {build: func(f *fixture) *http.Request {
		return jsonReq("POST", "/v1/admin/reconciliation/"+matrixAlert(f, "stay_overrun")+"/resolve", map[string]any{"note": "Cleared after a check"})
	}},
	"POST /v1/admin/payments/{id}/refund": {build: func(f *fixture) *http.Request {
		matrixAlert(f, "refund_failed")
		return jsonReq("POST", "/v1/admin/payments/"+f.paymentID.String()+"/refund", map[string]any{"reason": "Late charge returned"})
	}},
	"GET /v1/admin/audit": {build: func(f *fixture) *http.Request {
		testsupport.SeedPilotLot(f.env.t, f.env.db)
		return jsonReq("GET", "/v1/admin/audit", nil)
	}},
}

// gateCodes are the codes only the access gates produce. A request that
// passed the gates must not answer with one of them.
var gateCodes = []string{
	string(errcodes.AuthUnauthenticated), string(errcodes.AuthSessionRevoked),
	string(errcodes.AuthForbidden), string(errcodes.AuthAccountSuspended),
	string(errcodes.LegalAcceptanceRequired),
}

// outcome is what the policy of a route requires for one principal.
type outcome struct {
	status int    // 0 means: passes the gates (handler decides)
	code   string // required when status != 0
}

// row is one principal of the matrix.
type row struct {
	name  string
	token func(f *fixture) string
	role  authz.Role // role the token carries, "" for no usable identity
	kind  string     // anonymous | bad-token | revoked | suspended | active
	legal bool       // owes legal re-acceptance
}

var rows = []row{
	{name: "anonymous", token: func(*fixture) string { return "" }, kind: "anonymous"},
	{name: "tampered", token: func(f *fixture) string { return f.tampered }, kind: "bad-token"},
	{name: "expired", token: func(f *fixture) string { return f.expired }, kind: "bad-token"},
	{name: "alg-none", token: func(f *fixture) string { return f.algNone }, kind: "bad-token"},
	{name: "revoked-session", token: func(f *fixture) string { return f.revoked.token }, kind: "revoked"},
	{name: "suspended", token: func(f *fixture) string { return f.suspended.token }, kind: "suspended"},
	{name: "legal-pending-driver", token: func(f *fixture) string { return f.pending.token }, role: authz.RoleDriver, kind: "active", legal: true},
	{name: "admin", token: func(f *fixture) string { return f.admin.token }, role: authz.RoleAdmin, kind: "active"},
	{name: "attendant", token: func(f *fixture) string { return f.attendant.token }, role: authz.RoleAttendant, kind: "active"},
	{name: "other-driver", token: func(f *fixture) string { return f.other.token }, role: authz.RoleDriver, kind: "active"},
	// The owner goes last: owned deletes and logouts change its state.
	{name: "owner-driver", token: func(f *fixture) string { return f.owner.token }, role: authz.RoleDriver, kind: "active"},
}

// expected derives the outcome from the route policy (spec section 8).
func expected(p router.Policy, r row) outcome {
	if p.Public {
		return outcome{}
	}
	// A device route ignores bearer tokens: every user principal is anonymous
	// to it (design §7.8).
	if p.Device {
		return outcome{http.StatusUnauthorized, string(errcodes.DeviceUnauthenticated)}
	}
	switch r.kind {
	case "anonymous", "bad-token":
		return outcome{http.StatusUnauthorized, string(errcodes.AuthUnauthenticated)}
	case "revoked":
		return outcome{http.StatusUnauthorized, string(errcodes.AuthSessionRevoked)}
	case "suspended":
		return outcome{http.StatusForbidden, string(errcodes.AuthAccountSuspended)}
	}
	if !slices.Contains(p.Roles, r.role) {
		return outcome{http.StatusForbidden, string(errcodes.AuthForbidden)}
	}
	if r.legal && !p.LegalExempt {
		return outcome{http.StatusForbidden, string(errcodes.LegalAcceptanceRequired)}
	}
	return outcome{}
}

// Spec 15.5: the matrix is generated from the route registry, so a new route
// without an entry fails here.
func TestAuthzMatrix(t *testing.T) {
	e := newAPIEnv(t)
	for _, rt := range e.routes {
		if _, ok := matrix[rt.Pattern]; !ok {
			t.Errorf("route %s has no matrix entry", rt.Pattern)
		}
	}
	registered := map[string]bool{}
	for _, rt := range e.routes {
		registered[rt.Pattern] = true
	}
	for pattern := range matrix {
		if !registered[pattern] {
			t.Errorf("matrix entry %q is not a registered route", pattern)
		}
	}
	if t.Failed() {
		return
	}

	for _, rt := range e.routes {
		entry := matrix[rt.Pattern]
		t.Run(rt.Pattern, func(t *testing.T) {
			f := e.newFixture()
			if entry.payment {
				f.seedPayment()
			}
			if entry.reservation {
				f.seedReservation(entry.unpaid)
			}
			for _, r := range rows {
				want := expected(rt.Policy, r)
				if entry.owned && r.name == "other-driver" {
					// Not yours and not there look the same (spec section 8).
					want = outcome{http.StatusNotFound, string(entry.notFoundCode())}
				}
				rec := e.serve(entry.build(f), r.token(f))
				var body map[string]any // an open event stream has no JSON body
				if ct := rec.Header().Get("Content-Type"); ct != "text/event-stream" && !strings.HasPrefix(ct, "text/csv") {
					body = decodeBody(t, rec)
				}
				if want.status != 0 {
					if rec.Code != want.status || errCode(body) != want.code {
						t.Errorf("%s: got %d %q, want %d %q (body %s)",
							r.name, rec.Code, errCode(body), want.status, want.code, rec.Body)
					}
					if entry.owned && r.name == "other-driver" {
						assertSameAsMissing(t, e, f, entry, rec)
					}
					continue
				}
				// Passed the gates. A protected route must succeed for a valid
				// request; a public one only has to reach its handler.
				if rt.Policy.Public {
					if slices.Contains(gateCodes, errCode(body)) || rec.Code >= http.StatusInternalServerError ||
						rec.Code == http.StatusNotFound && errCode(body) == string(errcodes.HTTPNotFound) {
						t.Errorf("%s: got %d %q, want the request to reach the handler (body %s)",
							r.name, rec.Code, errCode(body), rec.Body)
					}
				} else if rec.Code < 200 || rec.Code >= 300 {
					t.Errorf("%s: got %d %q, want 2xx (body %s)", r.name, rec.Code, errCode(body), rec.Body)
				}
			}
			if rt.Policy.Device {
				deviceRows(t, e)
			}
		})
	}
}

// deviceRows are the device principals of a device route (design §7.8): a
// signed device sending a type its kind allows passes, any other type is 403.
func deviceRows(t *testing.T, e *apiEnv) {
	t.Helper()
	de := &deviceEnv{apiEnv: e, lotID: testsupport.SeedPilotLot(t, e.db)}
	podium := de.device(authz.DevicePodium)
	gateway := de.device(authz.DeviceSensorGateway)

	if rec := de.send(podium, de.eventBody(uuid.New(), "heartbeat", map[string]any{})); rec.Code != http.StatusOK {
		t.Errorf("device, allowed type: got %d %s, want 200", rec.Code, rec.Body)
	}
	scan := map[string]any{"credential": map[string]any{"kind": "ticket", "value": "ABCD1234EFGH5678"}}
	rec := de.send(gateway, de.eventBody(uuid.New(), "paystation.scan", scan))
	if rec.Code != http.StatusForbidden || errCode(decodeBody(t, rec)) != string(errcodes.DeviceEventNotAllowed) {
		t.Errorf("device, disallowed type: got %d %s, want 403 %s", rec.Code, rec.Body, errcodes.DeviceEventNotAllowed)
	}
}

// assertSameAsMissing checks that another driver's 404 equals the 404 for an
// id that does not exist, apart from meta.request_id.
func assertSameAsMissing(t *testing.T, e *apiEnv, f *fixture, entry matrixEntry, got *httptest.ResponseRecorder) {
	t.Helper()
	missing := *f
	missing.vehicleID = uuid.New()
	missing.reservationID = uuid.New()
	missing.paymentID = uuid.New()
	rec := e.serve(entry.build(&missing), f.owner.token)
	if rec.Code != http.StatusNotFound {
		t.Fatalf("missing resource: got %d %s, want 404", rec.Code, rec.Body)
	}
	strip := func(r *httptest.ResponseRecorder) map[string]any {
		b := decodeBody(t, r)
		delete(b["meta"].(map[string]any), "request_id")
		return b
	}
	if !reflect.DeepEqual(strip(got), strip(rec)) {
		t.Errorf("not-owned 404 %s differs from missing 404 %s", got.Body, rec.Body)
	}
	if got.Code != rec.Code {
		t.Errorf("not-owned status %d differs from missing %d", got.Code, rec.Code)
	}
}

// Any future direct registration on the api mux must show up in the registry
// or in the public allow-list below (A7 ruling). ServeMux cannot list its
// patterns, so this scans the production sources for registrations that skip
// router.Router, and checks the live mux for the registered ones.
func TestEveryServedPatternIsRegisteredOrAllowListed(t *testing.T) {
	e := newAPIEnv(t)

	allowList := map[string]bool{"GET /healthz": true, "GET /readyz": true}
	served := map[string]bool{}
	for p := range allowList {
		served[p] = true
	}
	for _, rt := range e.routes {
		served[rt.Pattern] = true
	}
	// The live mux resolves every served pattern to itself.
	for p := range served {
		method, path, _ := strings.Cut(p, " ")
		path = strings.ReplaceAll(path, "{id}", uuid.NewString())
		req := httptest.NewRequest(method, path, nil)
		rec := e.serve(req, "")
		if rec.Code == http.StatusNotFound && errCode(decodeBody(t, rec)) == string(errcodes.HTTPNotFound) {
			t.Errorf("pattern %q is not served by the mux", p)
		}
	}

	// Any 2-argument Handle/HandleFunc call with a literal pattern registers
	// straight on a mux, whatever the receiver is called. router.Router.Handle
	// takes 3 arguments and router.go passes a variable, so neither matches.
	// The health feature may register only the allow-listed probes.
	root := filepath.Join("..", "..")
	healthFile := filepath.Join("internal", "features", "health", "handler.go")
	var found []string
	for _, dir := range []string{filepath.Join("cmd", "api"), "internal"} {
		err := filepath.WalkDir(filepath.Join(root, dir), func(path string, de os.DirEntry, err error) error {
			if err != nil || de.IsDir() || !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
				return err
			}
			rel, _ := filepath.Rel(root, path)
			file, err := parser.ParseFile(token.NewFileSet(), path, nil, 0)
			if err != nil {
				return err
			}
			ast.Inspect(file, func(n ast.Node) bool {
				call, ok := n.(*ast.CallExpr)
				if !ok || len(call.Args) != 2 {
					return true
				}
				sel, ok := call.Fun.(*ast.SelectorExpr)
				if !ok || (sel.Sel.Name != "Handle" && sel.Sel.Name != "HandleFunc") {
					return true
				}
				lit, ok := call.Args[0].(*ast.BasicLit)
				if !ok || lit.Kind != token.STRING {
					return true
				}
				pattern, err := strconv.Unquote(lit.Value)
				if err != nil {
					pattern = lit.Value
				}
				if rel == healthFile && allowList[pattern] {
					return true
				}
				found = append(found, rel+": "+sel.Sel.Name+"("+lit.Value+")")
				return true
			})
			return nil
		})
		if err != nil {
			t.Fatalf("scan %s: %v", dir, err)
		}
	}
	for _, f := range found {
		t.Errorf("direct mux registration outside the router and the health allow-list: %s", f)
	}
}

// specPolicy restates the access policy of each route from spec section 8
// independently of the registry, so a wrong policy in a feature's Register
// fails here instead of being echoed by the matrix.
var specPolicy = map[string]struct {
	access      string // public | driver | admin | any | device
	legalExempt bool
	limit       *ratelimit.Rule // the route's Policy.Limit; nil means none
	// deviceLimits are the rules a device route consults, in order.
	deviceLimits []ratelimit.Rule
}{
	"GET /v1/legal/current":                               {access: "public"},
	"GET /v1/lots":                                        {access: "public", limit: &ratelimit.PublicReadIP},
	"GET /v1/lots/{id}":                                   {access: "public", limit: &ratelimit.PublicReadIP},
	"GET /v1/lots/{id}/availability":                      {access: "public", limit: &ratelimit.PublicReadIP},
	"GET /v1/lots/{id}/spaces":                            {access: "public", limit: &ratelimit.PublicReadIP},
	"GET /v1/lots/{id}/tariff":                            {access: "public", limit: &ratelimit.PublicReadIP},
	streamPattern:                                         {access: "public", limit: &ratelimit.SSEConnectIP},
	"POST /v1/auth/register":                              {access: "public", limit: &ratelimit.RegisterIP},
	"POST /v1/auth/verify":                                {access: "public", limit: &ratelimit.CodeSubmitIP},
	"POST /v1/auth/verify/resend":                         {access: "public", limit: &ratelimit.CodeRequestIP},
	"POST /v1/auth/password/forgot":                       {access: "public", limit: &ratelimit.CodeRequestIP},
	"POST /v1/auth/password/reset":                        {access: "public", limit: &ratelimit.CodeSubmitIP},
	"POST /v1/auth/invitations/accept":                    {access: "public", limit: &ratelimit.CodeSubmitIP},
	"POST /v1/auth/login":                                 {access: "public"},
	"POST /v1/auth/refresh":                               {access: "public", limit: &ratelimit.RefreshIP},
	"POST /v1/auth/logout":                                {access: "session", legalExempt: true},
	"POST /v1/auth/logout-all":                            {access: "session", legalExempt: true},
	"GET /v1/me":                                          {access: "any", legalExempt: true},
	"PATCH /v1/me":                                        {access: "any"},
	"DELETE /v1/me":                                       {access: "driver", legalExempt: true, limit: &ratelimit.DeleteAccountUser},
	"POST /v1/me/legal-acceptance":                        {access: "driver", legalExempt: true},
	"GET /v1/vehicles":                                    {access: "driver"},
	"POST /v1/vehicles":                                   {access: "driver", limit: &ratelimit.VehicleWriteUser},
	"GET /v1/vehicles/{id}":                               {access: "driver"},
	"PATCH /v1/vehicles/{id}":                             {access: "driver", limit: &ratelimit.VehicleWriteUser},
	"DELETE /v1/vehicles/{id}":                            {access: "driver", limit: &ratelimit.VehicleWriteUser},
	"POST /v1/reservations/quote":                         {access: "driver"},
	"POST /v1/reservations":                               {access: "driver", limit: &ratelimit.ReservationWriteUser},
	"GET /v1/reservations":                                {access: "driver"},
	"GET /v1/reservations/{id}":                           {access: "driver"},
	"PATCH /v1/reservations/{id}":                         {access: "driver", limit: &ratelimit.ReservationWriteUser},
	"POST /v1/reservations/{id}/pay":                      {access: "driver", limit: &ratelimit.ReservationPayUser},
	"POST /v1/reservations/{id}/cancel":                   {access: "driver", limit: &ratelimit.ReservationWriteUser},
	"GET /v1/reservations/{id}/qr":                        {access: "driver"},
	"GET /v1/payments":                                    {access: "driver"},
	"GET /v1/payments/{id}":                               {access: "driver"},
	"GET /v1/admin/admins":                                {access: "admin"},
	"POST /v1/admin/admins":                               {access: "admin", limit: &ratelimit.AdminWriteUser},
	"GET /v1/admin/lot":                                   {access: "admin"},
	"PATCH /v1/admin/lot":                                 {access: "admin", limit: &ratelimit.AdminWriteUser},
	"GET /v1/admin/lot/closures":                          {access: "admin"},
	"POST /v1/admin/lot/closures":                         {access: "admin", limit: &ratelimit.AdminWriteUser},
	"POST /v1/admin/lot/closures/{id}/end":                {access: "admin", limit: &ratelimit.AdminWriteUser},
	"POST /v1/admin/lot/closures/{id}/cancel":             {access: "admin", limit: &ratelimit.AdminWriteUser},
	"GET /v1/admin/reservations":                          {access: "admin"},
	"GET /v1/admin/reservations/{id}":                     {access: "admin"},
	"POST /v1/admin/reservations/{id}/cancel":             {access: "admin", limit: &ratelimit.AdminWriteUser},
	"POST /v1/admin/reservations/{id}/arrival-exceptions": {access: "admin", limit: &ratelimit.AdminWriteUser},
	"GET /v1/admin/arrival-exceptions":                    {access: "admin"},
	"GET /v1/admin/desk/history":                          {access: "admin"},
	"POST /v1/admin/desk/tickets":                         {access: "admin", limit: &ratelimit.AdminWriteUser},
	"POST /v1/admin/desk/overflow-passes":                 {access: "admin", limit: &ratelimit.AdminWriteUser},
	"GET /v1/admin/overflow-places/{id}/passes":           {access: "admin"},
	"POST /v1/admin/overflow-passes/{id}/void":            {access: "admin", limit: &ratelimit.AdminWriteUser},
	"GET /v1/admin/tariffs":                               {access: "admin"},
	"POST /v1/admin/tariffs":                              {access: "admin", limit: &ratelimit.AdminWriteUser},
	"GET /v1/admin/devices":                               {access: "admin"},
	"POST /v1/admin/devices":                              {access: "admin", limit: &ratelimit.AdminWriteUser},
	"POST /v1/admin/devices/{id}/rotate-key":              {access: "admin", limit: &ratelimit.AdminWriteUser},
	"POST /v1/admin/devices/{id}/disable":                 {access: "admin", limit: &ratelimit.AdminWriteUser},
	"GET /v1/admin/employee-cards":                        {access: "admin"},
	"POST /v1/admin/employee-cards":                       {access: "admin", limit: &ratelimit.AdminWriteUser},
	"POST /v1/admin/employee-cards/{id}/revoke":           {access: "admin", limit: &ratelimit.AdminWriteUser},
	"GET /v1/admin/employee-cards/{id}/stays":             {access: "admin"},
	"GET /v1/admin/users":                                 {access: "admin"},
	"GET /v1/admin/users/{id}":                            {access: "admin"},
	"POST /v1/admin/users/{id}/suspend":                   {access: "admin", limit: &ratelimit.AdminWriteUser},
	"POST /v1/admin/users/{id}/reactivate":                {access: "admin", limit: &ratelimit.AdminWriteUser},
	"GET /v1/admin/policies":                              {access: "admin"},
	"POST /v1/admin/policies":                             {access: "admin", limit: &ratelimit.AdminWriteUser},
	"GET /v1/admin/spaces":                                {access: "admin"},
	"POST /v1/admin/spaces/{code}/out-of-service":         {access: "admin", limit: &ratelimit.AdminWriteUser},
	"POST /v1/admin/spaces/{code}/in-service":             {access: "admin", limit: &ratelimit.AdminWriteUser},
	"POST /v1/admin/spaces":                               {access: "admin", limit: &ratelimit.AdminWriteUser},
	"PATCH /v1/admin/spaces/{code}":                       {access: "admin", limit: &ratelimit.AdminWriteUser},
	"POST /v1/admin/spaces/{code}/retire":                 {access: "admin", limit: &ratelimit.AdminWriteUser},
	"GET /v1/admin/levels":                                {access: "admin"},
	"POST /v1/admin/levels":                               {access: "admin", limit: &ratelimit.AdminWriteUser},
	"PATCH /v1/admin/levels/{id}":                         {access: "admin", limit: &ratelimit.AdminWriteUser},
	"POST /v1/admin/levels/{id}/retire":                   {access: "admin", limit: &ratelimit.AdminWriteUser},
	"POST /v1/admin/blocks":                               {access: "admin", limit: &ratelimit.AdminWriteUser},
	"PATCH /v1/admin/blocks/{id}":                         {access: "admin", limit: &ratelimit.AdminWriteUser},
	"POST /v1/admin/blocks/{id}/retire":                   {access: "admin", limit: &ratelimit.AdminWriteUser},
	"GET /v1/admin/overflow-places":                       {access: "admin"},
	"POST /v1/admin/overflow-places":                      {access: "admin", limit: &ratelimit.AdminWriteUser},
	"PATCH /v1/admin/overflow-places/{id}":                {access: "admin", limit: &ratelimit.AdminWriteUser},
	"POST /v1/admin/overflow-places/{id}/retire":          {access: "admin", limit: &ratelimit.AdminWriteUser},
	"GET /v1/admin/overflow-places/{id}/attendants":       {access: "admin"},
	"POST /v1/admin/overflow-places/{id}/attendants":      {access: "admin", limit: &ratelimit.AdminWriteUser},
	"POST /v1/admin/attendants/{id}/revoke":               {access: "admin", limit: &ratelimit.AdminWriteUser},
	"GET /v1/attendant/me":                                {access: "attendant"},
	"POST /v1/attendant/passes/scan":                      {access: "attendant", limit: &ratelimit.AttendantScanUser},
	"POST /v1/attendant/passes/{id}/check-in":             {access: "attendant", limit: &ratelimit.AttendantWriteUser},
	"POST /v1/attendant/passes/{id}/check-out":            {access: "attendant", limit: &ratelimit.AttendantWriteUser},
	"GET /v1/admin/dashboard":                             {access: "admin"},
	"GET /v1/admin/stream":                                {access: "admin", limit: &ratelimit.AdminStreamUser},
	"GET /v1/admin/analytics/occupancy":                   {access: "admin", limit: &ratelimit.AnalyticsReadUser},
	"GET /v1/admin/analytics/occupancy.csv":               {access: "admin", limit: &ratelimit.AnalyticsReadUser},
	"GET /v1/admin/analytics/heatmap":                     {access: "admin", limit: &ratelimit.AnalyticsReadUser},
	"GET /v1/admin/analytics/heatmap.csv":                 {access: "admin", limit: &ratelimit.AnalyticsReadUser},
	"GET /v1/admin/analytics/peaks":                       {access: "admin", limit: &ratelimit.AnalyticsReadUser},
	"GET /v1/admin/analytics/peaks.csv":                   {access: "admin", limit: &ratelimit.AnalyticsReadUser},
	"GET /v1/admin/analytics/reservations":                {access: "admin", limit: &ratelimit.AnalyticsReadUser},
	"GET /v1/admin/analytics/reservations.csv":            {access: "admin", limit: &ratelimit.AnalyticsReadUser},
	"GET /v1/admin/analytics/revenue":                     {access: "admin", limit: &ratelimit.AnalyticsReadUser},
	"GET /v1/admin/analytics/revenue.csv":                 {access: "admin", limit: &ratelimit.AnalyticsReadUser},
	"GET /v1/admin/stays":                                 {access: "admin"},
	"GET /v1/admin/stays/{id}":                            {access: "admin"},
	"POST /v1/admin/stays/{id}/lost-ticket":               {access: "admin", limit: &ratelimit.AdminWriteUser},
	"POST /v1/admin/stays/{id}/force-close":               {access: "admin", limit: &ratelimit.AdminWriteUser},
	"GET /v1/admin/reconciliation":                        {access: "admin"},
	"GET /v1/admin/reconciliation/{id}":                   {access: "admin"},
	"POST /v1/admin/reconciliation/{id}/resolve":          {access: "admin", limit: &ratelimit.AdminWriteUser},
	"POST /v1/admin/payments/{id}/refund":                 {access: "admin", limit: &ratelimit.AdminWriteUser},
	"GET /v1/admin/audit":                                 {access: "admin"},
	// A device route declares no Policy.Limit: the router applies DeviceIP
	// before DeviceAuth and the per-device rule after it.
	"POST /v1/devices/events": {access: "device", deviceLimits: []ratelimit.Rule{
		ratelimit.DeviceIP, ratelimit.DeviceRule(config.DefaultDeviceRateLimitPerS),
	}},
}

func TestRegistryMatchesSpecPolicies(t *testing.T) {
	limiter := &recordingLimiter{}
	e := newAPIEnv(t, func(d *deps) { d.limiter = limiter })
	for _, rt := range e.routes {
		want, ok := specPolicy[rt.Pattern]
		if !ok {
			t.Errorf("route %s has no spec policy", rt.Pattern)
			continue
		}
		got := "public"
		if !rt.Policy.Public {
			switch {
			case rt.Policy.Device:
				got = "device"
			case slices.Equal(rt.Policy.Roles, router.DriverOnly):
				got = "driver"
			case slices.Equal(rt.Policy.Roles, router.AdminOnly):
				got = "admin"
			case slices.Equal(rt.Policy.Roles, router.AttendantOnly):
				got = "attendant"
			case slices.Equal(rt.Policy.Roles, router.AnySession):
				got = "session"
			case slices.Equal(rt.Policy.Roles, router.AnyRole):
				got = "any"
			default:
				got = "custom"
			}
		}
		if got != want.access {
			t.Errorf("%s: access %s, spec says %s", rt.Pattern, got, want.access)
		}
		if rt.Policy.LegalExempt != want.legalExempt {
			t.Errorf("%s: legalExempt %v, spec says %v", rt.Pattern, rt.Policy.LegalExempt, want.legalExempt)
		}
		// A device route's Policy.Limit is nil; its fixed limits are checked
		// below through the rules the live route consults.
		switch got := rt.Policy.Limit; {
		case got == nil && want.limit == nil:
		case got == nil || want.limit == nil || *got != *want.limit:
			t.Errorf("%s: limit %s, spec says %s", rt.Pattern, ruleName(got), ruleName(want.limit))
		}
		if rt.Policy.Device {
			if got := deviceRouteRules(t, e, limiter); !slices.Equal(got, want.deviceLimits) {
				t.Errorf("%s: device limits %+v, spec says %+v", rt.Pattern, got, want.deviceLimits)
			}
		} else if want.deviceLimits != nil {
			t.Errorf("%s: spec lists device limits on a non-device route", rt.Pattern)
		}
	}
	if len(specPolicy) != len(e.routes) {
		t.Errorf("spec lists %d routes, registry has %d", len(specPolicy), len(e.routes))
	}
}

// recordingLimiter allows everything and records the rules it was asked about.
type recordingLimiter struct {
	mu    sync.Mutex
	rules []ratelimit.Rule
}

func (l *recordingLimiter) Allow(_ context.Context, r ratelimit.Rule, _ string) (ratelimit.Decision, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.rules = append(l.rules, r)
	return ratelimit.Decision{Allowed: true}, nil
}

// deviceRouteRules sends one signed heartbeat and returns the rules the route
// consulted, in order.
func deviceRouteRules(t *testing.T, e *apiEnv, l *recordingLimiter) []ratelimit.Rule {
	t.Helper()
	de := &deviceEnv{apiEnv: e, lotID: testsupport.SeedPilotLot(t, e.db)}
	d := de.device(authz.DevicePodium)
	l.mu.Lock()
	l.rules = nil
	l.mu.Unlock()
	if rec := de.send(d, de.eventBody(uuid.New(), "heartbeat", map[string]any{})); rec.Code != http.StatusOK {
		t.Fatalf("signed heartbeat: %d %s", rec.Code, rec.Body)
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	return slices.Clone(l.rules)
}

func ruleName(r *ratelimit.Rule) string {
	if r == nil {
		return "none"
	}
	return r.Name
}

// notFoundCode is the code another driver's resource answers with.
func (m matrixEntry) notFoundCode() errcodes.Code {
	if m.notFound != "" {
		return m.notFound
	}
	return errcodes.VehicleNotFound
}

// seedPayment gives the owner a completed reservation with a succeeded fee
// payment (f.paymentID), straight into the database.
func (f *fixture) seedPayment() {
	f.env.t.Helper()
	f.seedReservation(false)
	err := f.env.db.Super.QueryRow(f.env.t.Context(),
		`insert into payments (kind, method, amount_cents, status, idempotency_key, reservation_id, user_id, client_key,
		                       request_fingerprint, card_brand, card_last4, provider_ref, succeeded_at, created_at)
		 select 'reservation_fee', 'gateway_sim', 15000, 'succeeded', 'rsv-fee:'||r.public_id::text, r.id, r.user_id,
		        'key-'||r.public_id::text, decode(repeat('00', 32), 'hex'), 'visa', '4242', 'prov-matrix', $2, $2
		 from reservations r where r.public_id = $1
		 returning public_id`, f.reservationID, f.env.clk.Now()).Scan(&f.paymentID)
	if err != nil {
		f.env.t.Fatalf("seed fixture payment: %v", err)
	}
}

// matrixClosure returns the pilot lot closure named reason, inserting it over
// [start, end) the first time only: every row builds the request, and only
// the admin row ends or cancels it.
func matrixClosure(f *fixture, reason string, start, end time.Time) string {
	f.env.t.Helper()
	lot := testsupport.SeedPilotLot(f.env.t, f.env.db)
	var id string
	if err := f.env.db.Super.QueryRow(f.env.t.Context(),
		`with ins as (
		     insert into lot_closures (lot_id, period, reason, created_by)
		     select $1, tstzrange($2::timestamptz, $3::timestamptz, '[)'), $4, $5
		     where not exists (select 1 from lot_closures where reason = $4)
		     returning public_id)
		 select public_id::text from ins
		 union all select public_id::text from lot_closures where reason = $4
		 limit 1`, lot, start, end, reason, f.admin.userID).Scan(&id); err != nil {
		f.env.t.Fatalf("matrix closure: %v", err)
	}
	return id
}

// matrixStay returns the public id of the pilot lot's active ticket stay
// keyed by key, inserting it and counting it in the occupancy the first time
// only: every row builds the request, and only the admin row acts on it.
func matrixStay(f *fixture, key string) string {
	f.env.t.Helper()
	lot := testsupport.SeedPilotLot(f.env.t, f.env.db)
	var id string
	var inserted bool
	if err := f.env.db.Super.QueryRow(f.env.t.Context(),
		`with ins as (
		     insert into stays (lot_id, credential_kind, ticket_code_hash, status, tariff_version_id, accepted_at, entered_at)
		     select $1, 'ticket', sha256(('matrix:' || $2)::bytea), 'active', v.id, $3, $3
		     from (select id from tariff_versions where lot_id = $1 order by effective_from desc limit 1) v
		     where not exists (select 1 from stays where ticket_code_hash = sha256(('matrix:' || $2)::bytea))
		     returning public_id)
		 select public_id::text, true from ins
		 union all select public_id::text, false from stays where ticket_code_hash = sha256(('matrix:' || $2)::bytea)
		 limit 1`, lot, key, f.env.clk.Now()).Scan(&id, &inserted); err != nil {
		f.env.t.Fatalf("matrix stay: %v", err)
	}
	if inserted {
		if _, err := f.env.db.Super.Exec(f.env.t.Context(),
			`update lot_occupancy set occupied = occupied + 1, version = version + 1 where lot_id = $1`, lot); err != nil {
			f.env.t.Fatalf("matrix stay occupancy: %v", err)
		}
	}
	return id
}

// seedMatrixCard inserts an active card in the pilot lot and returns its
// public id. Its hash is random: the matrix never presents the card.
func seedMatrixCard(f *fixture) string {
	t := f.env.t
	lot := testsupport.SeedPilotLot(t, f.env.db)
	var id string
	if err := f.env.db.Super.QueryRow(t.Context(),
		`insert into employee_cards (lot_id, card_uid_hash, holder_name, employee_code)
		 values ($1, sha256($2::bytea), 'Matrix', 'MX-2') returning public_id::text`, lot, []byte(uuid.NewString())).Scan(&id); err != nil {
		t.Fatalf("seed matrix card: %v", err)
	}
	return id
}

// matrixAlert gives the fixture one open alert of the kind the first time and
// returns its public id: every row builds the request, only the admin row acts.
func matrixAlert(f *fixture, kind string) string {
	f.env.t.Helper()
	if f.alertID != "" {
		return f.alertID
	}
	lot := testsupport.SeedPilotLot(f.env.t, f.env.db)
	details := `{}`
	if kind == "refund_failed" {
		f.seedPayment()
		details = `{"reservation_id":"` + f.reservationID.String() + `","payment_id":"` + f.paymentID.String() + `","reason":"max_attempts"}`
	}
	if err := f.env.db.Super.QueryRow(f.env.t.Context(),
		`insert into reconciliation_alerts (lot_id, kind, details, opened_at) values ($1, $2, $3::jsonb, $4) returning public_id::text`,
		lot, kind, details, f.env.clk.Now()).Scan(&f.alertID); err != nil {
		f.env.t.Fatalf("matrix alert: %v", err)
	}
	return f.alertID
}

// matrixSeededBlock returns the public id of a seeded block. The space routes
// use seeded blocks, so they never fill the matrix block MXB that the block
// and level retire routes need empty.
func matrixSeededBlock(f *fixture, level, code string) string {
	f.env.t.Helper()
	lot := testsupport.SeedPilotLot(f.env.t, f.env.db)
	var id string
	if err := f.env.db.Super.QueryRow(f.env.t.Context(),
		`select b.public_id::text from lot_blocks b join lot_levels lv on lv.id = b.level_id
		 where lv.lot_id = $1 and lv.code = $2 and b.code = $3`, lot, level, code).Scan(&id); err != nil {
		f.env.t.Fatalf("matrix block %s/%s: %v", level, code, err)
	}
	return id
}

// matrixLayout returns the public ids of an empty level MXL and its empty block
// MXB, creating them once, so the layout routes can edit and retire for real.
func matrixLayout(f *fixture) (level, block string) {
	f.env.t.Helper()
	lot := testsupport.SeedPilotLot(f.env.t, f.env.db)
	ctx := f.env.t.Context()
	if _, err := f.env.db.Super.Exec(ctx,
		`insert into lot_levels (lot_id, code, name, sort) values ($1, 'MXL', 'Matrix', 9) on conflict do nothing`, lot); err != nil {
		f.env.t.Fatalf("matrix level: %v", err)
	}
	if _, err := f.env.db.Super.Exec(ctx,
		`insert into lot_blocks (level_id, code, name, sort)
		 select id, 'MXB', 'Matrix', 9 from lot_levels where lot_id = $1 and code = 'MXL' on conflict do nothing`, lot); err != nil {
		f.env.t.Fatalf("matrix block: %v", err)
	}
	if err := f.env.db.Super.QueryRow(ctx,
		`select lv.public_id::text, bl.public_id::text from lot_levels lv join lot_blocks bl on bl.level_id = lv.id
		 where lv.lot_id = $1 and lv.code = 'MXL' and bl.code = 'MXB'`, lot).Scan(&level, &block); err != nil {
		f.env.t.Fatalf("matrix layout ids: %v", err)
	}
	return level, block
}

// matrixPlace returns the public id of an overflow place, creating it once, so
// the edit and retire routes act on a real row.
// matrixPass seeds an issued pass at the matrix place and returns its public
// id. Each call adds a pass, so a void in one row leaves the next row its own.
func matrixPass(f *fixture) string {
	f.env.t.Helper()
	place := matrixPlace(f)
	var id string
	err := f.env.db.Super.QueryRow(f.env.t.Context(), `
		insert into overflow_passes (place_id, lot_id, plate_display, code_hash, delivery, status, issued_by, issued_at, expires_at, updated_at)
		select id, lot_id, 'M-1', sha256(gen_random_uuid()::text::bytea), 'print', 'issued', $2, $3, $4, $3 from overflow_places where public_id = $1
		returning public_id::text`, place, f.admin.userID, f.env.clk.Now(), f.env.clk.Now().Add(time.Hour)).Scan(&id)
	if err != nil {
		f.env.t.Fatalf("matrix pass: %v", err)
	}
	return id
}

func matrixPlace(f *fixture) string {
	f.env.t.Helper()
	lot := testsupport.SeedPilotLot(f.env.t, f.env.db)
	ctx := f.env.t.Context()
	if _, err := f.env.db.Super.Exec(ctx,
		`insert into overflow_places (lot_id, name, address, capacity) values ($1, 'Matrix place', 'Calle Matrix 1', 10)
		 on conflict do nothing`, lot); err != nil {
		f.env.t.Fatalf("matrix place: %v", err)
	}
	var id string
	if err := f.env.db.Super.QueryRow(ctx,
		`select public_id::text from overflow_places where lot_id = $1 and name = 'Matrix place' and retired_at is null`, lot).Scan(&id); err != nil {
		f.env.t.Fatalf("matrix place id: %v", err)
	}
	return id
}

// matrixAttendantPass seeds a pass of the fixture attendant's place in the
// given status (a fresh one for every request).
func matrixAttendantPass(f *fixture, status string) string {
	f.env.t.Helper()
	var hash [32]byte
	if _, err := rand.Read(hash[:]); err != nil {
		f.env.t.Fatal(err)
	}
	now := f.env.clk.Now()
	var id string
	err := f.env.db.Super.QueryRow(f.env.t.Context(), `
		insert into overflow_passes (place_id, lot_id, plate_display, code_hash, delivery, status, issued_by, issued_at, expires_at, updated_at,
		                             checked_in_at, checked_in_by)
		select pl.id, pl.lot_id, 'M-1', $2, 'print', $3::text, $4::bigint, $5::timestamptz, $6, $5::timestamptz, case when $3::text = 'inside' then $5::timestamptz end, case when $3::text = 'inside' then $4::bigint end
		from overflow_places pl where pl.id = $1 returning public_id::text`,
		f.attendantPlace, hash[:], status, f.attendant.userID, now, now.Add(time.Hour)).Scan(&id)
	if err != nil {
		f.env.t.Fatalf("matrix attendant pass: %v", err)
	}
	return id
}
