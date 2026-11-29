package main

import (
	"net/http"
	"testing"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/errcodes"
)

// An attendant token is good for the logout endpoints and nothing else that
// exists outside /v1/attendant/ (design §7.7, D14).
func TestAttendantAuth_CannotReachDriverOrAdmin(t *testing.T) {
	e := newAPIEnv(t)
	f := e.newFixture()
	tok := f.attendant.token

	for _, tc := range []struct{ method, path string }{
		{http.MethodGet, "/v1/me"},
		{http.MethodPatch, "/v1/me"},
		{http.MethodGet, "/v1/vehicles"},
		{http.MethodGet, "/v1/admin/dashboard"},
		{http.MethodGet, "/v1/reservations"},
	} {
		rec := e.serve(jsonReq(tc.method, tc.path, nil), tok)
		if rec.Code != http.StatusForbidden || errCode(decodeBody(t, rec)) != string(errcodes.AuthForbidden) {
			t.Errorf("%s %s: %d %s, want 403 auth.forbidden", tc.method, tc.path, rec.Code, rec.Body)
		}
	}
	if rec := e.serve(jsonReq(http.MethodPost, "/v1/auth/logout", nil), tok); rec.Code != http.StatusNoContent {
		t.Errorf("logout: %d %s, want 204", rec.Code, rec.Body)
	}
	// The logout revoked the session: the token is now refused.
	rec := e.serve(jsonReq(http.MethodPost, "/v1/auth/logout-all", nil), tok)
	if rec.Code != http.StatusUnauthorized || errCode(decodeBody(t, rec)) != string(errcodes.AuthSessionRevoked) {
		t.Errorf("after logout: %d %s, want 401 auth.session_revoked", rec.Code, rec.Body)
	}
}
