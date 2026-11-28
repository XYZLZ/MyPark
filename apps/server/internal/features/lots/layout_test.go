package lots

import "testing"

func TestNormalizeCode(t *testing.T) {
	for _, tc := range []struct {
		raw, want string
		ok        bool
	}{
		{" n1 ", "N1", true}, {"e-12", "E-12", true}, {"", "", false}, {"A_B", "", false}, {"ABCDEFGHIJK", "", false}, {"ñ", "", false},
	} {
		got, err := normalizeCode(tc.raw)
		if (err == nil) != tc.ok || got != tc.want {
			t.Errorf("normalizeCode(%q) = %q, %v; want %q ok=%v", tc.raw, got, err, tc.want, tc.ok)
		}
	}
}
