package auth

import (
	"strings"
	"testing"
	"time"
)

func TestCredentials(t *testing.T) {
	if _, err := NewCredentials([]byte("short")); err == nil {
		t.Fatal("accepted a short HMAC key")
	}
	c, err := NewCredentials([]byte(strings.Repeat("x", 32)))
	if err != nil {
		t.Fatal(err)
	}
	code, err := c.NewCode()
	if err != nil || !ValidCode(code) {
		t.Fatalf("NewCode returned %q, %v", code, err)
	}
	hash := c.CodeHash(code)
	if !c.CheckCode(hash[:], code) || c.CheckCode(hash[:], "not a code") {
		t.Fatal("code verification failed")
	}
	token, err := c.NewToken()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := TokenHash(token); err != nil {
		t.Fatal(err)
	}
	if _, err := TokenHash(token + "="); err == nil {
		t.Fatal("accepted non-canonical bearer token")
	}
	if !c.CheckCSRF("session", c.CSRF("session")) || c.CheckCSRF("another", c.CSRF("session")) {
		t.Fatal("CSRF token failed session binding")
	}
}

func TestNormalizeEmail(t *testing.T) {
	for _, raw := range []string{"NAME <a@b.test>", "x@y.test\nz", "two spaces@b.test"} {
		if _, ok := NormalizeEmail(raw); ok {
			t.Fatalf("accepted %q", raw)
		}
	}
	if got, ok := NormalizeEmail(" N@ACME.Test "); !ok || got != "n@acme.test" {
		t.Fatalf("NormalizeEmail returned %q, %t", got, ok)
	}
}

func TestSealedCode(t *testing.T) {
	secret := []byte(strings.Repeat("x", 32))
	sealed, err := SealCode(secret, "004219")
	if err != nil {
		t.Fatal(err)
	}
	got, err := OpenCode(secret, sealed)
	if err != nil || got != "004219" {
		t.Fatalf("OpenCode returned %q, %v", got, err)
	}
	if _, err := OpenCode([]byte(strings.Repeat("y", 32)), sealed); err == nil {
		t.Fatal("opened the queued code with a different key")
	}
}

func TestDeviceProof(t *testing.T) {
	c, err := NewCredentials([]byte(strings.Repeat("x", 32)))
	if err != nil {
		t.Fatal(err)
	}
	issued := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	proof := c.DeviceProof("tech@example.test", issued)
	for _, tc := range []struct {
		name, email, proof string
		at                 time.Time
		want               bool
	}{
		{"fresh", "tech@example.test", proof, issued.Add(time.Hour), true},
		{"near expiry", "tech@example.test", proof, issued.Add(DeviceProofLifetime - time.Second), true},
		{"expired", "tech@example.test", proof, issued.Add(DeviceProofLifetime), false},
		{"from the future", "tech@example.test", proof, issued.Add(-2 * time.Minute), false},
		{"other email", "lead@example.test", proof, issued, false},
		{"tampered", "tech@example.test", proof[:len(proof)-2] + "AA", issued, false},
		{"empty", "tech@example.test", "", issued, false},
		{"garbage", "tech@example.test", "not base64!", issued, false},
	} {
		if got := c.CheckDeviceProof(tc.email, tc.proof, tc.at); got != tc.want {
			t.Errorf("%s: CheckDeviceProof = %t, want %t", tc.name, got, tc.want)
		}
	}
}
