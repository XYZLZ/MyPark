package gate

import (
	"errors"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/apperr"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/errcodes"
)

func TestCheckRegister(t *testing.T) {
	if err := checkRegister(true, "Ana", "EMP-1"); err != nil {
		t.Fatalf("valid input: %v", err)
	}
	err := checkRegister(false, "", strings.Repeat("c", employeeCodeMax+1))
	ae, ok := errors.AsType[*apperr.Error](err)
	if !ok || ae.Code != errcodes.ValidationFailed {
		t.Fatalf("err = %v, want a validation.failed apperr", err)
	}
	for _, f := range []string{"card_uid", "holder_name", "employee_code"} {
		if !strings.Contains(err.Error(), f) {
			t.Errorf("error %q does not name %s", err, f)
		}
	}
}

func TestCardView(t *testing.T) {
	at := pgtype.Timestamptz{Valid: true}
	c := cardView(uuid.New(), "Ana", "EMP-1", cardActive, at, pgtype.Timestamptz{}, uuid.Nil)
	if c.OpenStayID != nil || c.RevokedAt != nil {
		t.Errorf("card = %+v, want no open stay and not revoked", c)
	}
	open := uuid.New()
	c = cardView(uuid.New(), "Ana", "EMP-1", cardRevoked, at, at, open)
	if c.OpenStayID == nil || *c.OpenStayID != open || c.RevokedAt == nil {
		t.Errorf("card = %+v, want the open stay and a revoked_at", c)
	}
}
