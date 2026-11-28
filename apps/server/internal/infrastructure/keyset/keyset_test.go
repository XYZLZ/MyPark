package keyset_test

import (
	"encoding/base64"
	"errors"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/XYZLZ/MyPark/apps/server/internal/domain/apperr"
	"github.com/XYZLZ/MyPark/apps/server/internal/infrastructure/keyset"
)

func TestCursor_RoundTrip(t *testing.T) {
	at := time.Date(2026, 11, 16, 15, 4, 5, 123456789, time.FixedZone("x", -4*3600))
	id := uuid.New()
	gotAt, gotID, err := keyset.Decode(keyset.Encode(at, id))
	if err != nil || !gotAt.Equal(at) || gotID != id {
		t.Fatalf("round trip = %v %v %v, want %v %v", gotAt, gotID, err, at, id)
	}
}

func TestCursor_Tampered(t *testing.T) {
	enc := func(s string) string { return base64.RawURLEncoding.EncodeToString([]byte(s)) }
	good := keyset.Encode(time.Now(), uuid.New())
	for name, in := range map[string]string{
		"not base64":   "!!!",
		"no separator": enc("nope"),
		"bad time":     enc("yesterday|" + uuid.NewString()),
		"bad id":       enc(time.Now().Format(time.RFC3339Nano) + "|abc"),
		"truncated":    good[:len(good)-5],
		"oversized":    strings.Repeat("A", 4096),
	} {
		if _, _, err := keyset.Decode(in); !errors.Is(err, keyset.ErrBadCursor) {
			t.Errorf("%s: err = %v, want ErrBadCursor", name, err)
		}
		if _, _, err := keyset.DecodeField(in); err == nil || !isInvalid(err) {
			t.Errorf("%s: DecodeField = %v, want a 422", name, err)
		}
	}
}

func TestLimit(t *testing.T) {
	if n, err := keyset.ParseLimit(""); n != keyset.DefaultLimit || err != nil {
		t.Errorf("empty = %d %v", n, err)
	}
	if _, err := keyset.ParseLimit("x"); err == nil {
		t.Error("non-number accepted")
	}
	for n, ok := range map[int]bool{0: false, 1: true, 50: true, 51: false} {
		if err := keyset.CheckLimit(n); (err == nil) != ok {
			t.Errorf("CheckLimit(%d) = %v", n, err)
		}
	}
}

func isInvalid(err error) bool {
	ae, ok := errors.AsType[*apperr.Error](err)
	return ok && ae.Kind == apperr.KindInvalid
}

// The integer-id cursor of the tables without a public id (tariff and policy
// versions, preflight F2).
func TestIDCursor_RoundTrip(t *testing.T) {
	at := time.Date(2026, 11, 25, 10, 5, 0, 123456000, time.UTC)
	gotAt, gotID, err := keyset.DecodeIDField(keyset.EncodeID(at, 42))
	if err != nil || !gotAt.Equal(at) || gotID != 42 {
		t.Fatalf("round trip = %v %d %v, want %v 42", gotAt, gotID, err, at)
	}
}

func TestIDCursor_Tampered(t *testing.T) {
	enc := func(s string) string { return base64.RawURLEncoding.EncodeToString([]byte(s)) }
	now := time.Now().Format(time.RFC3339Nano)
	good := keyset.EncodeID(time.Now(), 7)
	for name, in := range map[string]string{
		"not base64":   "!!!",
		"no separator": enc("nope"),
		"bad time":     enc("yesterday|7"),
		"bad id":       enc(now + "|abc"),
		"zero id":      enc(now + "|0"),
		"negative id":  enc(now + "|-3"),
		"uuid id":      keyset.Encode(time.Now(), uuid.New()),
		"truncated":    good[:len(good)-5],
		"oversized":    strings.Repeat("A", 4096),
	} {
		if _, _, err := keyset.DecodeIDField(in); err == nil || !isInvalid(err) {
			t.Errorf("%s: DecodeIDField = %v, want a 422", name, err)
		}
	}
}

// The string-key cursor of the lists ordered by a code (the admin spaces).
func TestEncodeKey_RoundTrip(t *testing.T) {
	valid := regexp.MustCompile(`^[A-Za-z0-9-]{1,10}$`)
	for _, key := range []string{"E001", "A-10"} {
		got, err := keyset.DecodeKeyField(keyset.EncodeKey(key), valid)
		if err != nil || got != key {
			t.Errorf("round trip %q = %q, %v", key, got, err)
		}
	}
	enc := func(s string) string { return base64.RawURLEncoding.EncodeToString([]byte(s)) }
	for name, in := range map[string]string{
		"empty":       "",
		"not base64":  "!!",
		"oversized":   strings.Repeat("A", 4096),
		"no prefix":   enc("x|E001"),
		"empty key":   enc("k|"),
		"bad pattern": enc("k|E_1"),
		"too long":    enc("k|" + strings.Repeat("E", 11)),
	} {
		_, err := keyset.DecodeKeyField(in, valid)
		if err == nil || !isInvalid(err) {
			t.Errorf("%s: err = %v, want a 422", name, err)
		}
	}
}
