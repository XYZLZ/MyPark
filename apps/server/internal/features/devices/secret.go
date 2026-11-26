package devices

import (
	"encoding/base64"
	"fmt"
	"io"

	"github.com/google/uuid"

	"github.com/XYZLZ/MyPark/apps/server/internal/devicefleet"
)

// SecretBytes is the length of a device HMAC key.
const SecretBytes = 32

// NewSecret draws a device secret from r (crypto/rand in production): the 32
// raw bytes the device uses as its HMAC key, and the unpadded base64url text
// (43 characters) an admin is shown once. On a short read or a read error it
// returns no secret, and the error never carries one.
func NewSecret(r io.Reader) (raw []byte, shown string, err error) {
	buf := make([]byte, SecretBytes)
	if _, err := io.ReadFull(r, buf); err != nil {
		clear(buf)
		return nil, "", fmt.Errorf("devices: draw secret: %w", err)
	}
	return buf, base64.RawURLEncoding.EncodeToString(buf), nil
}

// IsFleet reports whether id is one of the six simulator fleet devices. Their
// secrets are derived from the fleet secret, so they cannot be rotated.
func IsFleet(id uuid.UUID) bool {
	for _, d := range devicefleet.Devices() {
		if d.PublicID == id {
			return true
		}
	}
	return false
}
