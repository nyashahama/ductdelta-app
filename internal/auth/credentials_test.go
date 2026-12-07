package auth

import (
	"strings"
	"testing"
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
