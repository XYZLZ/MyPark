package overflow

import (
	"strings"
	"testing"
)

func TestValidMapsURL(t *testing.T) {
	const host = "https://www.google.com/"
	cases := []struct {
		raw  string
		want bool
	}{
		{"https://maps.app.goo.gl/abc", true},
		{"https://www.google.com/maps/place/x", true},
		{"https://google.com/maps?q=1,2", true},
		{"https://maps.google.com/?q=a", true},
		{"https://goo.gl/maps/abc", true},
		{"https://www.google.com.do/maps/place/Zona+Colonial", true},
		{"https://google.com.do/maps", true},
		{"http://www.google.com/maps", false},
		{"javascript:alert(1)", false},
		{"ftp://maps.google.com/x", false},
		{"https://evil.com/maps", false},
		{"https://google.com.evil.com/maps", false},
		{"https://www.google.com@evil.com/maps", false},
		{"https://evil.com@www.google.com/maps", false},
		{"https://www.google.com:8443/maps", false},
		{"https://www.google.com\\@evil.com/", false},
		{"https://www.google.com/a b", false},
		{"https://www.google.com/a\nb", false},
		{"//www.google.com/maps", false},
		{"", false},
		{host + strings.Repeat("a", 500-len(host)), true},
		{host + strings.Repeat("a", 501-len(host)), false},
	}
	for _, c := range cases {
		if got := ValidMapsURL(c.raw); got != c.want {
			t.Errorf("ValidMapsURL(%q) = %v, want %v", c.raw, got, c.want)
		}
	}
}
