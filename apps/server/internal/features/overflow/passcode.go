package overflow

import (
	"strings"
	"time"

	"github.com/XYZLZ/MyPark/apps/server/internal/features/gate"
)

// passQRPrefix starts the text a pass QR encodes: the prefix, then the 16
// characters of the pass code (D12). A reservation QR never starts with it.
const passQRPrefix = "MPPASS:"

// lotZone is the lot's civil time (America/Santo_Domingo, UTC-4, no DST): a
// pass is valid until its midnight, and emails show times on its clock.
var lotZone = time.FixedZone("America/Santo_Domingo", -4*60*60)

// ParsePassCode returns the normalized 16-character code of a scanned or typed
// pass, with or without the MPPASS: prefix and the grouping. Any other text,
// such as a reservation QR, is not a pass code.
func ParsePassCode(raw string) (string, bool) {
	return gate.NormalizeTicketCode(strings.TrimPrefix(strings.TrimSpace(raw), passQRPrefix))
}

// HashPassCode is the only form in which a pass code is stored or compared:
// sha256 of the normalized code.
func HashPassCode(code string) []byte { return gate.HashTicketCode(code) }

// endOfLotDay returns the first lot-local midnight after t: when a pass
// issued at t stops admitting.
func endOfLotDay(t time.Time) time.Time {
	l := t.In(lotZone)
	return time.Date(l.Year(), l.Month(), l.Day()+1, 0, 0, 0, 0, lotZone)
}
