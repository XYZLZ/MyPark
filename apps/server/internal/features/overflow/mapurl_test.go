package overflow

import (
	"strings"
	"testing"
)

func TestValidMapsURL(t *testing.T) {
	const host = "https://www.google.com/maps/"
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
		{"https://maps.google.com/?q=18.47,-69.88", true},
		{"https://maps.google.com/maps?q=x", true},
		{"https://maps.google.com/maps/place/x", true},
		{"https://maps.google.com/anything/at/all", false},
		{"https://maps.google.com//url?q=https://evil.example", false},
		{"https://maps.google.com///url?q=https://evil.example", false},
		{"https://maps.google.com/URL?q=https://evil.example", false},
		{"https://maps.google.com/u/0/url?q=https://evil.example", false},
		{"https://maps.google.com/search?q=x", false},
		{"https://www.google.com//maps", false},
		{"https://www.google.com/maps//x", false},
		{"https://maps.app.goo.gl/x?y=z", true},
		{"https://google.com.do/maps?q=a", true},
		{"HTTPS://WWW.GOOGLE.COM/maps/place/x", true},
		{"https://maps.google.com/url?q=https://evil.example", false},
		{"https://maps.google.com/url/x", false},
		{"https://www.google.com/%6Daps/x", false},
		{"https://www.google.com/maps/it's", false},
		{"https://goo.gl/abc", false},
		{"https://goo.gl/maps", false},
		{"https://www.google.com/url?q=https://evil.example", false},
		{"https://www.google.com/", false},
		{"https://www.google.com/mapsx", false},
		{"https://www.google.com.do/search?q=x", false},
		{"https://www.google.com/maps/../url?q=https://evil.example", false},
		{"https://www.google.com/maps/%2e%2e/url", false},
		{"https://www.google.com/maps\"onmouseover=alert(1)", false},
		{"https://www.google.com/maps/<script>", false},
		{"https://www.google.com/maps/%0d%0aSet-Cookie:x", false},
		{"https://www.google.com/maps/%0A", false},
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

func TestNormalizeMapsURL(t *testing.T) {
	got, ok := normalizeMapsURL("HTTPS://WWW.GOOGLE.COM/maps/place/Zona%20Colonial?x=1#frag")
	if !ok || got != "https://www.google.com/maps/place/Zona%20Colonial?x=1#frag" {
		t.Errorf("normalized = %q, %v", got, ok)
	}
}
