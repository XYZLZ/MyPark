package config_test

import (
	"os"
	"strings"
	"testing"

	"github.com/XYZLZ/MyPark/apps/server/internal/config"
)

func TestLoad_AdminSSEMaxStreams(t *testing.T) {
	c, err := config.Load(env(map[string]string{"DATABASE_URL": "postgres://x"}))
	if err != nil {
		t.Fatal(err)
	}
	if got := c.AdminSSEMaxStreams(); got != 20 {
		t.Errorf("default = %d, want 20", got)
	}
	for _, v := range []string{"1", "200"} {
		c, err := config.Load(env(map[string]string{"DATABASE_URL": "postgres://x", "ADMIN_SSE_MAX_STREAMS": v}))
		if err != nil {
			t.Fatalf("%s rejected: %v", v, err)
		}
		if got := c.AdminSSEMaxStreams(); got != map[string]int{"1": 1, "200": 200}[v] {
			t.Errorf("override %s = %d", v, got)
		}
	}
	for _, v := range []string{"0", "201", "abc"} {
		_, err := config.Load(env(map[string]string{"DATABASE_URL": "postgres://x", "ADMIN_SSE_MAX_STREAMS": v}))
		if err == nil || !strings.Contains(err.Error(), "ADMIN_SSE_MAX_STREAMS") {
			t.Errorf("%s: err = %v, want one naming ADMIN_SSE_MAX_STREAMS", v, err)
		}
	}
	if !strings.Contains(c.String(), "admin_sse_max_streams=20") {
		t.Errorf("String() = %s, want admin_sse_max_streams=20", c.String())
	}
}

func TestComposeDefaultsMatchAdminSSEMaxStreams(t *testing.T) {
	b, err := os.ReadFile("../../../../deploy/compose/docker-compose.yml")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(b), "ADMIN_SSE_MAX_STREAMS: ${ADMIN_SSE_MAX_STREAMS:-20}") {
		t.Error("compose file lacks ADMIN_SSE_MAX_STREAMS: ${ADMIN_SSE_MAX_STREAMS:-20}")
	}
}
