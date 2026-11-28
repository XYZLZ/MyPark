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
		// Desktop place links keep raw ! * ( ) [ ] and non-ASCII: Go would escape them, the stored
		// canonical form does, and the checked path is the same.
		{"https://www.google.com/maps/place/Parque+Colon/@18.4729,-69.8843,17z/data=!3m1!4b1!4m6!3m5", true},
		{"https://www.google.com/maps/place/Foo+(Bar)/@18.4,-69.8,17z", true},
		{"https://www.google.com/maps/dir/Parque+Colon/Zona+Colonial/@18.4,-69.8,15z/data=*21m2", true},
		{"https://www.google.com/maps/place/a[b]c|d", true},
		{"https://www.google.com/maps/place/Catedral é", false},
		{"https://www.google.com/maps/place/Catedral%20%C3%A9", true},
		{"https://www.google.com/maps/place/Catedralé", true},
		{"https://www.google.com/maps/a%2Cb%3Fc%25", true},
		{"https://www.google.com/maps/%6daps", false},
		{"https://www.google.com/maps/%6Daps/x", false},
		{"https://www.google.com/maps/%2f", false},
		{"https://www.google.com/maps%2Fx", false},
		{"https://www.google.com/maps/%2E%2E/url", false},
		{"https://www.google.com/maps/%2e", false},
		{"https://www.google.com/maps/%7E", false},
		{"https://www.google.com/maps/%zz", false},
		{"https://www.google.com/maps/(a\"b)", false},
		{"https://www.google.com/maps/(a'b)", false},
		{"https://www.google.com/maps/(<b)", false},
		{"https://www.google.com/maps/(a)//b", false},
		{"https://www.google.com/maps/(a)/../url", false},
		{"https://www.google.com/maps/dir//Parque/@18.4,-69.8", false},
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

func TestNormalizeMapsURLCanonicalPath(t *testing.T) {
	cases := []struct{ raw, want string }{
		// A path Go can write back as pasted stays as pasted.
		{"https://www.google.com/maps/place/Foo+(Bar)/@18.4,-69.8,17z/data=!3m1", "https://www.google.com/maps/place/Foo+(Bar)/@18.4,-69.8,17z/data=!3m1"},
		// One character Go cannot keep raw makes it write the whole path canonically; it decodes the same.
		{"https://www.google.com/maps/place/Foo+(Bar)/data=!3m1|x", "https://www.google.com/maps/place/Foo+%28Bar%29/data=%213m1%7Cx"},
		{"https://www.google.com/maps/place/Catedralé", "https://www.google.com/maps/place/Catedral%C3%A9"},
	}
	for _, c := range cases {
		if got, ok := normalizeMapsURL(c.raw); !ok || got != c.want {
			t.Errorf("normalizeMapsURL(%q) = %q, %v; want %q", c.raw, got, ok, c.want)
		}
	}
}
