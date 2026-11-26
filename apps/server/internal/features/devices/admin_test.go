package devices_test

import (
	"bytes"
	"encoding/base64"
	"errors"
	"testing"
	"testing/iotest"

	"github.com/google/uuid"

	"github.com/XYZLZ/MyPark/apps/server/internal/devicefleet"
	"github.com/XYZLZ/MyPark/apps/server/internal/features/devices"
)

func TestNewSecret(t *testing.T) {
	raw, shown, err := devices.NewSecret(bytes.NewReader(bytes.Repeat([]byte{0xfb, 0xff}, 16)))
	if err != nil {
		t.Fatal(err)
	}
	if len(raw) != 32 || len(shown) != 43 {
		t.Fatalf("len(raw) = %d, len(shown) = %d, want 32 and 43", len(raw), len(shown))
	}
	// 0xfb 0xff encodes with '-' and '_' in base64url, never '+', '/' or '='.
	if bytes.ContainsAny([]byte(shown), "+/=") {
		t.Errorf("shown %q is not unpadded base64url", shown)
	}
	back, err := base64.RawURLEncoding.DecodeString(shown)
	if err != nil || !bytes.Equal(back, raw) {
		t.Errorf("shown does not decode back to raw: %v", err)
	}
}

func TestNewSecret_ReadErrors(t *testing.T) {
	if raw, shown, err := devices.NewSecret(bytes.NewReader(make([]byte, 31))); err == nil || raw != nil || shown != "" {
		t.Errorf("short reader: got %v %q %v, want an error and no secret", raw, shown, err)
	}
	boom := errors.New("entropy exhausted")
	if raw, shown, err := devices.NewSecret(iotest.ErrReader(boom)); !errors.Is(err, boom) || raw != nil || shown != "" {
		t.Errorf("failing reader: got %v %q %v, want the reader error and no secret", raw, shown, err)
	}
}

func TestIsFleet(t *testing.T) {
	for _, d := range devicefleet.Devices() {
		if !devices.IsFleet(d.PublicID) {
			t.Errorf("%s is not fleet", d.Name)
		}
	}
	if devices.IsFleet(uuid.New()) || devices.IsFleet(uuid.Nil) {
		t.Error("a random id is fleet")
	}
}
