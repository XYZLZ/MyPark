package auth_test

import (
	"context"
	"net/http"
	"testing"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/secret"
	auditpg "github.com/XYZLZ/MyPark/apps/server/internal/features/audit/postgres"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/auth"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/database"
	"github.com/XYZLZ/MyPark/apps/server/internal/testsupport"
)

const demoAttendantEmail = "encargado.demo@mypark.test"

func (e *env) seedAttendant(in auth.SeedAttendantInput) (created bool, err error) {
	e.t.Helper()
	d := auth.SeedDeps{Hasher: e.hasher, Audit: auditpg.NewRecorder(), Clock: e.clock}
	err = database.NewTxRunner(e.db.App).InTx(e.t.Context(), func(ctx context.Context) error {
		var err error
		created, err = auth.SeedAttendant(ctx, d, in)
		return err
	})
	return created, err
}

func TestSeedAttendant_IdempotentOnEmail(t *testing.T) {
	e := newEnv(t)
	lotID := testsupport.SeedPilotLot(t, e.db)
	var placeID int64
	if err := e.db.Super.QueryRow(t.Context(),
		`insert into overflow_places (lot_id, name, address, capacity) values ($1, 'Plaza', 'Calle 1', 2) returning id`, lotID).Scan(&placeID); err != nil {
		t.Fatal(err)
	}
	in := auth.SeedAttendantInput{
		Email: demoAttendantEmail, FirstName: "Pedro", LastName: "Encargado",
		Password: secret.String("demo-attendant-pw-1"), PlaceID: placeID,
	}
	created, err := e.seedAttendant(in)
	if err != nil || !created {
		t.Fatalf("first run = %v, %v", created, err)
	}
	row := e.text(`select role||'/'||status||'/'||(email_verified_at is not null)::text||'/'||attendant_place_id::text
		from users where email = $1`, demoAttendantEmail)
	if want := "attendant/active/true/" + e.text(`select id::text from overflow_places`); row != want {
		t.Errorf("row = %q, want %q", row, want)
	}
	hash := e.text(`select password_hash from users where email = $1`, demoAttendantEmail)

	created, err = e.seedAttendant(in)
	if err != nil || created {
		t.Fatalf("second run = %v, %v, want skipped", created, err)
	}
	if e.count(`select count(*) from users where role = 'attendant'`) != 1 {
		t.Error("want exactly one attendant")
	}
	if got := e.text(`select password_hash from users where email = $1`, demoAttendantEmail); got != hash {
		t.Error("second run rewrote the hash")
	}
	if rec := e.post(pathLogin, map[string]any{"email": demoAttendantEmail, "password": "demo-attendant-pw-1", "client_kind": "web"}); rec.Code != http.StatusOK {
		t.Errorf("seeded attendant cannot log in: %d %s", rec.Code, rec.Body)
	}
}
