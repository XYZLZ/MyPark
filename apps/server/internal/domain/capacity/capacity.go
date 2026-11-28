// Package capacity holds the reservation cap rule shared by the booking path
// (reservations) and the space retire path (lots). It is a leaf package so
// lots can use it without importing reservations, which imports tariffs,
// which imports lots.
package capacity

// Cap is floor(pct * effectiveCapacity / 100), or 0 for a non-positive
// capacity or percentage (design 8.3).
func Cap(maxReservablePct, effectiveCapacity int) int {
	if effectiveCapacity <= 0 || maxReservablePct <= 0 {
		return 0
	}
	return maxReservablePct * effectiveCapacity / 100
}
