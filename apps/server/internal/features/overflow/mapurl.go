package overflow

import (
	"encoding/hex"
	"net/url"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/keyset"
)

// maxMapsURL is the longest pasted maps link (matches the column check).
const maxMapsURL = 500

// mapsHosts is the allow-list of hosts a pasted maps link may point to (D12,
// preflight F18): the Google Maps hosts, their short links and the local
// Dominican domain. The match is exact, so google.com.evil.com is refused.
var mapsHosts = map[string]bool{
	"google.com":        true,
	"www.google.com":    true,
	"maps.google.com":   true,
	"google.com.do":     true,
	"www.google.com.do": true,
	"maps.app.goo.gl":   true,
	"goo.gl":            true,
}

// mapsPathRule is the path a host may serve. Google and goo.gl also host
// general redirectors (/url?q=..., goo.gl/<id>), so a bare host check would let
// a "map link" land anywhere; the maps hosts below are restricted to map paths.
// Task 11's zod check must mirror these rules.
func mapsPathOK(host, path string) bool {
	path = strings.ToLower(path)
	if strings.Contains(path, "//") {
		return false
	}
	mapsPath := path == "/maps" || strings.HasPrefix(path, "/maps/")
	switch host {
	case "maps.app.goo.gl":
		return true
	case "maps.google.com":
		return path == "/" || mapsPath
	case "goo.gl":
		return strings.HasPrefix(path, "/maps/")
	default: // google.com, www.google.com, google.com.do, www.google.com.do
		return mapsPath
	}
}

// normalizeMapsURL checks a pasted link and returns its normalized form (the
// one stored and emitted): https only, at most 500 characters, a host on the
// allow-list (matched after lower-casing the scheme and host), a path allowed
// for that host (an allow-list, empty segments and dot segments refused), and no credentials, port, whitespace, control character,
// backslash, quote (single or double), angle bracket, dot segment, encoded unreserved
// character or slash, lower-case escape, or encoded CR, LF or NUL.
func normalizeMapsURL(raw string) (string, bool) {
	if raw == "" || utf8.RuneCountInString(raw) > maxMapsURL {
		return "", false
	}
	for _, r := range raw {
		if unicode.IsSpace(r) || unicode.IsControl(r) || strings.ContainsRune("\\\"'<>", r) {
			return "", false
		}
	}
	low := strings.ToLower(raw)
	if strings.Contains(low, "%0d") || strings.Contains(low, "%0a") || strings.Contains(low, "%00") {
		return "", false
	}
	u, err := url.Parse(raw)
	if err != nil || u.User != nil || u.Opaque != "" || !strings.EqualFold(u.Scheme, "https") {
		return "", false
	}
	u.Scheme = "https"
	u.Host = strings.ToLower(u.Host)
	if !mapsHosts[u.Host] {
		return "", false
	}
	// An escape Go would not write (an unreserved character or "/", lower-case
	// hex) is refused, so no encoding hides a slash, a dot or a letter of /maps
	// from the checks below. A raw character that Go would escape ("!", "(", "*",
	// "[", non-ASCII ...) is fine: the stored link is the canonical u.String(), which
	// decodes to the same path that was checked.
	if !canonicalEscapes(escapedPath(u)) {
		return "", false
	}
	for _, seg := range strings.Split(u.Path, "/") {
		if seg == ".." || seg == "." {
			return "", false
		}
	}
	if !mapsPathOK(u.Host, u.Path) {
		return "", false
	}
	out := u.String()
	if utf8.RuneCountInString(out) > maxMapsURL {
		return "", false
	}
	return out, true
}

// escapedPath is the path as it was pasted: RawPath when Go kept one, else the
// default encoding (which equals the pasted text then).
func escapedPath(u *url.URL) string {
	if u.RawPath != "" {
		return u.RawPath
	}
	return u.EscapedPath()
}

// canonicalEscapes reports whether every %XX in a path is one Go would write: hex
// in upper case, and a byte that is not unreserved (letters, digits, -_.~) or "/".
// url.Parse has already rejected a malformed escape.
func canonicalEscapes(p string) bool {
	for i := 0; i+2 < len(p); i++ {
		if p[i] != '%' {
			continue
		}
		hi, lo := p[i+1], p[i+2]
		if (hi >= 'a' && hi <= 'f') || (lo >= 'a' && lo <= 'f') {
			return false
		}
		b, err := hex.DecodeString(p[i+1 : i+3])
		if err != nil || strings.ContainsRune("-_.~/", rune(b[0])) ||
			(b[0] >= '0' && b[0] <= '9') || (b[0] >= 'A' && b[0] <= 'Z') || (b[0] >= 'a' && b[0] <= 'z') {
			return false
		}
		i += 2
	}
	return true
}

// ValidMapsURL reports whether raw is a link the driver may be sent to.
func ValidMapsURL(raw string) bool {
	_, ok := normalizeMapsURL(raw)
	return ok
}

// mapsURLError is the 422 for a pasted link that fails ValidMapsURL.
func mapsURLError() error {
	return keyset.FieldError("maps_url", "map_url", "")
}
