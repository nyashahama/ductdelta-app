package auth

import (
	"net/netip"
	"time"

	"github.com/nyashahama/ductdelta-app/internal/domain"
)

type User struct {
	ID      domain.UserID `json:"id"`
	Email   string        `json:"email"`
	Name    string        `json:"name"`
	Role    Role          `json:"role"`
	Active  bool          `json:"active"`
	Version int           `json:"version"`
}

type Tenant struct {
	ID         domain.TenantID `json:"id"`
	Name       string          `json:"name"`
	TimeZone   string          `json:"time_zone"`
	UnitSystem string          `json:"unit_system"`
}

type Profile struct {
	User   User   `json:"user"`
	Tenant Tenant `json:"tenant"`
}

type Device struct {
	ID         domain.AuthSessionID `json:"id"`
	Kind       SessionKind          `json:"kind"`
	UserAgent  *string              `json:"user_agent"`
	CreatedAt  time.Time            `json:"created_at"`
	LastSeenAt time.Time            `json:"last_seen_at"`
	Current    bool                 `json:"current"`
}

type Session struct {
	Principal Principal
	Profile
	ExpiresAt time.Time
}

type RequestMeta struct {
	IP        netip.Addr
	UserAgent string
	RequestID string
	// DeviceProof is the client's proof of an earlier sign-in, if it has one.
	DeviceProof string
	// KnownDevice is set by the service once DeviceProof checks out for the address.
	KnownDevice bool
}

type IssueCode struct {
	Email      string
	Hash       [32]byte
	SealedCode string
	RequestMeta
}

type ExchangeCode struct {
	Email     string
	Matches   func([]byte) bool
	TokenHash [32]byte
	Kind      SessionKind
	RequestMeta
}

type Invitation struct {
	ID    domain.UserID `json:"id"`
	Email string        `json:"email"`
	Name  string        `json:"name"`
	Role  Role          `json:"role"`
}

type UserPatch struct {
	Name   *string `json:"name"`
	Role   *Role   `json:"role"`
	Active *bool   `json:"active"`
}

type UserUpdate struct {
	ID             domain.UserID
	Version        int
	IdempotencyKey domain.IdempotencyKey
	Patch          UserPatch
}
