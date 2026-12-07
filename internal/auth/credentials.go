package auth

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"fmt"
	"math/big"
	"net/mail"
	"strings"
)

const tokenBytes = 32

// Credentials signs codes and CSRF proofs and generates opaque session tokens.
type Credentials struct {
	secret []byte
}

func NewCredentials(secret []byte) (*Credentials, error) {
	if len(secret) < 32 {
		return nil, errors.New("authentication secret must be at least 32 bytes")
	}
	return &Credentials{secret: append([]byte(nil), secret...)}, nil
}

func (c *Credentials) NewCode() (string, error) {
	n, err := rand.Int(rand.Reader, big.NewInt(1_000_000))
	if err != nil {
		return "", err
	}
	return fmt.Sprintf("%06d", n.Int64()), nil
}

func (c *Credentials) CodeHash(code string) [sha256.Size]byte {
	return mac(c.secret, code)
}

func (c *Credentials) CheckCode(hash []byte, code string) bool {
	want := c.CodeHash(code)
	return hmac.Equal(want[:], hash)
}

func (c *Credentials) NewToken() (string, error) {
	var raw [tokenBytes]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(raw[:]), nil
}

func TokenHash(token string) ([sha256.Size]byte, error) {
	raw, err := base64.RawURLEncoding.Strict().DecodeString(token)
	if err != nil || len(raw) != tokenBytes || len(token) != base64.RawURLEncoding.EncodedLen(tokenBytes) {
		return [sha256.Size]byte{}, errors.New("invalid session token")
	}
	return sha256.Sum256([]byte(token)), nil
}

func (c *Credentials) CSRF(sessionID string) string {
	hash := mac(c.secret, "csrf:"+sessionID)
	return base64.RawURLEncoding.EncodeToString(hash[:])
}

func (c *Credentials) CheckCSRF(sessionID, token string) bool {
	return hmac.Equal([]byte(c.CSRF(sessionID)), []byte(token))
}

func (c *Credentials) SealCode(code string) (string, error) {
	return SealCode(c.secret, code)
}

// SealCode protects the code carried by the durable email queue.
func SealCode(secret []byte, code string) (string, error) {
	box, err := codeCipher(secret)
	if err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(box.Seal(nil, nil, []byte(code), nil)), nil
}

func OpenCode(secret []byte, sealed string) (string, error) {
	box, err := codeCipher(secret)
	if err != nil {
		return "", err
	}
	bytes, err := base64.RawURLEncoding.DecodeString(sealed)
	if err != nil {
		return "", err
	}
	plain, err := box.Open(nil, nil, bytes, nil)
	return string(plain), err
}

func codeCipher(secret []byte) (cipher.AEAD, error) {
	if len(secret) < 32 {
		return nil, errors.New("authentication secret must be at least 32 bytes")
	}
	key := mac(secret, "ductdelta/email-code-queue/v1")
	block, err := aes.NewCipher(key[:])
	if err != nil {
		return nil, err
	}
	return cipher.NewGCMWithRandomNonce(block)
}

func mac(secret []byte, value string) [sha256.Size]byte {
	h := hmac.New(sha256.New, secret)
	_, _ = h.Write([]byte(value))
	var hash [sha256.Size]byte
	h.Sum(hash[:0])
	return hash
}

func ValidCode(code string) bool {
	return len(code) == 6 && strings.IndexFunc(code, func(r rune) bool { return r < '0' || r > '9' }) == -1
}

func NormalizeEmail(email string) (string, bool) {
	email = strings.ToLower(strings.TrimSpace(email))
	if len(email) > 254 {
		return "", false
	}
	a, err := mail.ParseAddress(email)
	return email, err == nil && a.Address == email && a.Name == ""
}
