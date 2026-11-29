package auth_test

import (
	"crypto/ed25519"

	gojwt "github.com/golang-jwt/jwt/v5"
	"github.com/google/uuid"
	"net/http"
	"testing"
	"time"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/apperr"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/authz"
	"github.com/XYZLZ/MyPark/apps/server/internal/domain/errcodes"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/jwt"
	"github.com/XYZLZ/MyPark/apps/server/internal/testsupport"
)

const pathAttendantProbe = "/v1/attendant/test-probe"

// activeAttendant inserts an active attendant of a fresh overflow place that
// never accepted the legal documents.
func (e *env) activeAttendant(email string) userInfo {
	e.t.Helper()
	hash, err := e.hasher.PasswordHasher.Hash(e.t.Context(), loginPassword)
	if err != nil {
		e.t.Fatal(err)
	}
	_, seeded := testsupport.SeedAttendant(e.t, e.db, testsupport.SeedPilotLot(e.t, e.db), hash, e.clock.Now(), nil)
	e.exec(`update users set email = $2 where id = $1`, seeded.ID, email)
	return userInfo{ID: seeded.ID, PublicID: seeded.PublicID}
}

// forgeToken signs claims with the test key, so a token can carry a role and
// an audience that Sign would never pair.
func (e *env) forgeToken(u userInfo, sid uuid.UUID, role, aud string) string {
	e.t.Helper()
	tok := gojwt.NewWithClaims(gojwt.SigningMethodEdDSA, gojwt.MapClaims{
		"iss": jwt.Issuer, "aud": aud, "sub": u.PublicID.String(), "sid": sid.String(), "role": role,
		"iat": e.clock.Now().Unix(), "exp": e.clock.Now().Add(time.Minute).Unix(),
	})
	tok.Header["kid"] = "test"
	out, err := tok.SignedString(ed25519.NewKeyFromSeed(jwtSeed))
	if err != nil {
		e.t.Fatal(err)
	}
	return out
}

func (e *env) webLogin(email string) resp {
	e.t.Helper()
	return e.post(pathLogin, map[string]any{"email": email, "password": loginPassword, "client_kind": "web"})
}

func TestAuthenticate_AudienceMustMatchRole(t *testing.T) {
	t.Run("attendant row with the driver audience", func(t *testing.T) {
		e := newEnv(t)
		u := e.activeAttendant("att@example.com")
		sid := e.claims(pairOf(t, e.webLogin("att@example.com")).access).SessionID
		tok := e.forgeToken(u, sid, "attendant", jwt.Audience) // right role, wrong audience
		_, err := e.authenticator.Authenticate(t.Context(), tok)
		wantAppErr(t, err, apperr.KindUnauthenticated, errcodes.AuthSessionRevoked)
	})
	t.Run("driver row with the attendant audience", func(t *testing.T) {
		e := newEnv(t)
		u := e.activeDriver("drv@example.com")
		sid := e.claims(e.loginAccess("drv@example.com")).SessionID
		tok := e.forgeToken(u, sid, "driver", jwt.AttendantAudience) // right role, wrong audience
		_, err := e.authenticator.Authenticate(t.Context(), tok)
		wantAppErr(t, err, apperr.KindUnauthenticated, errcodes.AuthSessionRevoked)
	})
	t.Run("attendant row with the attendant audience", func(t *testing.T) {
		e := newEnv(t)
		e.activeAttendant("att@example.com")
		p, err := e.authenticator.Authenticate(t.Context(), pairOf(t, e.webLogin("att@example.com")).access)
		if err != nil {
			t.Fatalf("Authenticate: %v", err)
		}
		if p.Role != authz.RoleAttendant || p.LegalPending {
			t.Errorf("principal = %+v", p)
		}
	})
}

func TestLogin_AttendantOnMobileForbidden(t *testing.T) {
	e := newEnv(t)
	e.activeAttendant("att@example.com")

	rec := e.post(pathLogin, loginBody("att@example.com", loginPassword)) // mobile
	if rec.Code != http.StatusForbidden || rec.errCode() != string(errcodes.AuthForbidden) {
		t.Fatalf("mobile: %d %s, want 403 auth.forbidden", rec.Code, rec.errCode())
	}
	if n := e.count(`select count(*) from auth_sessions where client_kind = 'mobile'`); n != 0 {
		t.Errorf("mobile sessions = %d after a refused login", n)
	}
	if n := e.count(`select count(*) from audit_log where action = 'auth.login_failed'`); n != 0 {
		t.Errorf("failed-login audit rows = %d, want none", n)
	}
	// Equal timing: the password was verified once, as on every path.
	if got := len(e.hasher.verifies()); got != 1 {
		t.Errorf("password verifications = %d, want 1", got)
	}
	// A wrong password is still a plain 401, not a hint about the role.
	rec = e.post(pathLogin, loginBody("att@example.com", "Wrong-pass-77"))
	if rec.Code != http.StatusUnauthorized || rec.errCode() != string(errcodes.AuthInvalidCredentials) {
		t.Errorf("wrong password on mobile: %d %s, want 401 auth.invalid_credentials", rec.Code, rec.errCode())
	}

	rec = e.webLogin("att@example.com")
	pr := pairOf(t, rec)
	if c := e.claims(pr.access); c.Audience != jwt.AttendantAudience || c.Role != authz.RoleAttendant {
		t.Errorf("web claims = aud %q role %q", c.Audience, c.Role)
	}
}

func TestAttendantRefresh_KeepsAudienceAndHonorsSuspension(t *testing.T) {
	e := newEnv(t)
	u := e.activeAttendant("att@example.com")
	pr := pairOf(t, e.webLogin("att@example.com"))

	next := pairOf(t, e.refresh(pr.refresh))
	if c := e.claims(next.access); c.Audience != jwt.AttendantAudience {
		t.Errorf("refreshed aud = %q, want %q", c.Audience, jwt.AttendantAudience)
	}
	e.exec(`update users set status = 'suspended' where id = $1`, u.ID)
	e.clock.Advance(time.Minute)
	rec := e.refresh(next.refresh)
	if rec.Code != http.StatusUnauthorized || rec.errCode() != string(errcodes.AuthSessionRevoked) {
		t.Errorf("refresh of a suspended attendant: %d %s, want 401 auth.session_revoked", rec.Code, rec.errCode())
	}
}

func TestLegal_AttendantExempt(t *testing.T) {
	e := newEnv(t)
	e.activeAttendant("att@example.com")
	tok := pairOf(t, e.webLogin("att@example.com")).access
	if rec := e.do(http.MethodGet, pathAttendantProbe, tok); rec.Code != http.StatusOK {
		t.Fatalf("attendant on an attendant route: %d %s, want 200", rec.Code, rec.Body)
	}
	// A driver token is refused on the attendant surface.
	e.activeDriver("drv@example.com")
	if rec := e.do(http.MethodGet, pathAttendantProbe, e.loginAccess("drv@example.com")); rec.Code != http.StatusForbidden {
		t.Errorf("driver on an attendant route: %d, want 403", rec.Code)
	}
	// An attendant is refused on the driver probe.
	if rec := e.do(http.MethodGet, pathProbe, tok); rec.Code != http.StatusForbidden {
		t.Errorf("attendant on a driver route: %d, want 403", rec.Code)
	}
}
