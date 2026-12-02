package desk

import (
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// Route policy (admin only, write-limited) is pinned by the authz matrix in
// cmd/api. A request that reaches the handler without a principal is a 401,
// never a panic or a lot read.
func TestAdmit_WithoutPrincipalIsUnauthenticated(t *testing.T) {
	h := NewHandler(nil, nil, nil, nil, slog.New(slog.NewTextHandler(io.Discard, nil)))
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/v1/admin/desk/tickets", strings.NewReader(`{}`))
	h.admit(rec, req)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("status = %d, want 401", rec.Code)
	}
}
