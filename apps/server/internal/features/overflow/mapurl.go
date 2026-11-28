package overflow

import (
	"net/url"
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

// ValidMapsURL reports whether raw is a link the driver may be sent to: an
// https URL of at most 500 characters whose host is on the allow-list, with no
// credentials, port, whitespace, control character or backslash.
func ValidMapsURL(raw string) bool {
	if raw == "" || utf8.RuneCountInString(raw) > maxMapsURL {
		return false
	}
	for _, r := range raw {
		if unicode.IsSpace(r) || unicode.IsControl(r) || r == '\\' {
			return false
		}
	}
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || u.User != nil || u.Opaque != "" {
		return false
	}
	return mapsHosts[u.Host]
}

// mapsURLError is the 422 for a pasted link that fails ValidMapsURL.
func mapsURLError() error {
	return keyset.FieldError("maps_url", "map_url", "")
}
