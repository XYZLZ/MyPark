package admin

import (
	"crypto/sha256"
	"encoding/hex"
	"strings"
)

// QueryHash returns the first 12 hex characters of the sha256 of s, trimmed
// and lowercased. The audit row of a search stores it instead of the typed
// value, which may be an email or a plate (M4-34).
func QueryHash(s string) string {
	sum := sha256.Sum256([]byte(strings.ToLower(strings.TrimSpace(s))))
	return hex.EncodeToString(sum[:])[:12]
}
