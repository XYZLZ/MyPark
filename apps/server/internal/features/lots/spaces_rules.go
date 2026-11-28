package lots

import (
	"time"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/capacity"
)

// SlotLoad is the number of reservations holding one 5-minute slot.
type SlotLoad struct {
	Start time.Time
	Held  int
}

// RetireCap applies the cap rule of a space retire (plan D6). capacity and
// outOfService are the lot's live counts before the retire, and
// wasOutOfService says whether the retired space is one of them. newCap is
// the reservation cap after the retire.
//
// blocked=false means allowed; when blocked, first is the first slot whose
// held exceeds newCap. Only a retire that lowers the cap can be blocked:
// retiring an out-of-service space leaves the effective capacity, and so the
// cap, unchanged.
func RetireCap(pct, capacityNow, outOfService int, wasOutOfService bool, loads []SlotLoad) (first SlotLoad, newCap int, blocked bool) {
	oos := outOfService
	if wasOutOfService {
		oos--
	}
	oldCap := capacity.Cap(pct, capacityNow-outOfService)
	newCap = capacity.Cap(pct, (capacityNow-1)-oos)
	if newCap >= oldCap {
		return SlotLoad{}, newCap, false
	}
	for _, l := range loads {
		if l.Held > newCap {
			return l, newCap, true
		}
	}
	return SlotLoad{}, newCap, false
}
