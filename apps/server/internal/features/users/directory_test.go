package users

import "testing"

func TestSearchTerms(t *testing.T) {
	for _, tc := range []struct {
		name, q, text, id string
	}{
		{"plain", "Mar", "mar", ""},
		{"trimmed", "  MAR\t", "mar", ""},
		{"accents kept", "María", "maría", ""},
		{"too short for an id", "abc", "abc", ""},
		{"hex prefix", "ABCD", "abcd", "abcd"},
		{"uuid prefix with dash", "ABCDEF12-3456", "abcdef12-3456", "abcdef12-3456"},
		{"percent and underscore stay", "50%_", "50%_", ""},
		{"empty", "   ", "", ""},
	} {
		if text, id := searchTerms(tc.q); text != tc.text || id != tc.id {
			t.Errorf("%s: searchTerms(%q) = %q, %q; want %q, %q", tc.name, tc.q, text, id, tc.text, tc.id)
		}
	}
}
