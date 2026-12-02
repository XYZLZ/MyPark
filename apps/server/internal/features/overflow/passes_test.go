package overflow

import (
	"strings"
	"testing"
	"time"
)

func TestParsePassCode(t *testing.T) {
	reservationQR := strings.Repeat("A", 86)
	tests := []struct {
		name, raw, want string
		ok              bool
	}{
		{"prefixed and grouped", "MPPASS:abcd-efgh-jkmn-pqrs", "ABCDEFGHJKMNPQRS", true},
		{"bare", "abcdefghjkmnpqrs", "ABCDEFGHJKMNPQRS", true},
		{"grouped with spaces", " ABCD EFGH-JKMN-PQRS ", "ABCDEFGHJKMNPQRS", true},
		{"look-alike letters", "MPPASS:ABCDEFGHJKMNPQ1O", "ABCDEFGHJKMNPQ10", true},
		{"a reservation QR", reservationQR, "", false},
		{"prefix alone", "MPPASS:", "", false},
		{"too short", "MPPASS:ABCD", "", false},
		{"too long", "MPPASS:ABCDEFGHJKMNPQRSA", "", false},
		{"not crockford", "MPPASS:ABCDEFGHJKMNPQR!", "", false},
		{"empty", "", "", false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, ok := ParsePassCode(tt.raw)
			if got != tt.want || ok != tt.ok {
				t.Errorf("ParsePassCode(%q) = %q, %v; want %q, %v", tt.raw, got, ok, tt.want, tt.ok)
			}
		})
	}
}

func TestHashPassCode_NormalizesAndIsStable(t *testing.T) {
	a, b := HashPassCode("abcd-efgh-jkmn-pqrs"), HashPassCode("ABCDEFGHJKMNPQRS")
	if len(a) != 32 || string(a) != string(b) {
		t.Errorf("hashes differ or are not 32 bytes: %x vs %x", a, b)
	}
}

func TestEndOfLotDay(t *testing.T) {
	zone := time.FixedZone("x", -4*60*60)
	tests := []struct{ name, now, want string }{
		{"a minute before midnight", "2026-12-14T23:59:00-04:00", "2026-12-15T00:00:00-04:00"},
		{"midnight exactly is the next midnight", "2026-12-15T00:00:00-04:00", "2026-12-16T00:00:00-04:00"},
		{"given in UTC", "2026-12-15T03:59:59Z", "2026-12-15T00:00:00-04:00"},
		{"UTC day ahead of the lot", "2026-12-15T04:00:00Z", "2026-12-16T00:00:00-04:00"},
		{"month end", "2026-12-31T12:00:00-04:00", "2027-01-01T00:00:00-04:00"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			now, err := time.Parse(time.RFC3339, tt.now)
			if err != nil {
				t.Fatal(err)
			}
			want, _ := time.Parse(time.RFC3339, tt.want)
			if got := endOfLotDay(now); !got.Equal(want) || !got.In(zone).Equal(want) {
				t.Errorf("endOfLotDay(%s) = %s, want %s", tt.now, got.In(zone).Format(time.RFC3339), tt.want)
			}
		})
	}
}
