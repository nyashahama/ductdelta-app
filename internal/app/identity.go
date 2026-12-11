package app

import (
	"context"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
)

type RequestMeta = auth.RequestMeta

// IdentityRepository owns identity persistence and transaction boundaries.
type IdentityRepository interface {
	IssueCode(context.Context, auth.IssueCode) error
	ExchangeCode(context.Context, auth.ExchangeCode) (auth.Session, error)
	ResolveSession(context.Context, [32]byte, auth.SessionKind) (auth.Session, error)
	CheckStreamSession(context.Context, auth.Principal) error
	ListDevices(context.Context, auth.Principal) ([]auth.Device, error)
	RevokeDevice(context.Context, auth.Principal, domain.AuthSessionID, string) error
	ListUsers(context.Context, auth.Principal, domain.UserID, int) ([]auth.User, error)
	InviteUser(context.Context, auth.Principal, auth.Invitation, string) (auth.User, bool, error)
	UpdateUser(context.Context, auth.Principal, auth.UserUpdate, string) (auth.User, error)
}

type Identity struct {
	repo        IdentityRepository
	credentials *auth.Credentials
}

func NewIdentity(repo IdentityRepository, credentials *auth.Credentials) *Identity {
	return &Identity{repo: repo, credentials: credentials}
}

func validateField(fields []domain.FieldError, field, message string, valid bool) []domain.FieldError {
	if valid {
		return fields
	}
	return append(fields, domain.FieldError{Field: field, Message: message})
}

func validate(fields []domain.FieldError) error {
	if len(fields) == 0 {
		return nil
	}
	return &domain.ValidationError{Fields: fields}
}

func (i *Identity) RequestCode(ctx context.Context, rawEmail string, meta RequestMeta) error {
	address, ok := auth.NormalizeEmail(rawEmail)
	if !ok {
		return validate(validateField(nil, "email", "Enter a valid email address.", false))
	}
	code, err := i.credentials.NewCode()
	if err != nil {
		return err
	}
	sealed, err := i.credentials.SealCode(code)
	if err != nil {
		return err
	}
	meta.KnownDevice = i.credentials.CheckDeviceProof(address, meta.DeviceProof, time.Now())
	return i.repo.IssueCode(ctx, auth.IssueCode{
		Email: address, Hash: i.credentials.CodeHash(code), SealedCode: sealed, RequestMeta: meta,
	})
}

type SignIn struct {
	auth.Session
	Token string
	// DeviceProof lets this device keep requesting codes while the address is flooded.
	DeviceProof string
}

func (i *Identity) VerifyCode(ctx context.Context, rawEmail, code, client string, meta RequestMeta) (SignIn, error) {
	address, ok := auth.NormalizeEmail(rawEmail)
	fields := validateField(nil, "email", "Enter a valid email address.", ok)
	fields = validateField(fields, "code", "Enter a six-digit code.", auth.ValidCode(code))
	fields = validateField(fields, "client", "Must be mobile or web.", client == "mobile" || client == "web")
	if err := validate(fields); err != nil {
		return SignIn{}, err
	}
	kind := auth.Bearer
	if client == "web" {
		kind = auth.Cookie
	}
	token, err := i.credentials.NewToken()
	if err != nil {
		return SignIn{}, err
	}
	hash, err := auth.TokenHash(token)
	if err != nil {
		return SignIn{}, err
	}
	now := time.Now()
	meta.KnownDevice = i.credentials.CheckDeviceProof(address, meta.DeviceProof, now)
	session, err := i.repo.ExchangeCode(ctx, auth.ExchangeCode{
		Email: address, Matches: func(hash []byte) bool { return i.credentials.CheckCode(hash, code) },
		TokenHash: hash, Kind: kind, RequestMeta: meta,
	})
	if err != nil {
		return SignIn{}, err
	}
	return SignIn{Session: session, Token: token, DeviceProof: i.credentials.DeviceProof(address, now)}, nil
}

func (i *Identity) Authenticate(ctx context.Context, token string, kind auth.SessionKind) (auth.Session, error) {
	hash, err := auth.TokenHash(token)
	if err != nil {
		return auth.Session{}, domain.ErrUnauthenticated
	}
	return i.repo.ResolveSession(ctx, hash, kind)
}

// CheckStreamSession revalidates an established stream without extending its device expiry.
func (i *Identity) CheckStreamSession(ctx context.Context, p auth.Principal) error {
	return i.repo.CheckStreamSession(ctx, p)
}

func (i *Identity) Devices(ctx context.Context, principal auth.Principal) ([]auth.Device, error) {
	if err := ownDevices(principal); err != nil {
		return nil, err
	}
	return i.repo.ListDevices(ctx, principal)
}

func (i *Identity) Revoke(ctx context.Context, principal auth.Principal, id domain.AuthSessionID, requestID string) error {
	if err := ownDevices(principal); err != nil {
		return err
	}
	return i.repo.RevokeDevice(ctx, principal, id, requestID)
}

func ownDevices(principal auth.Principal) error {
	return auth.Require(principal, auth.ManageOwnJobAndDevices, auth.Resource{
		TenantID: principal.TenantID, OwnerID: principal.UserID,
	})
}

func (i *Identity) Users(ctx context.Context, principal auth.Principal, before domain.UserID, limit int) ([]auth.User, error) {
	if err := manageUsers(principal); err != nil {
		return nil, err
	}
	return i.repo.ListUsers(ctx, principal, before, limit)
}

func (i *Identity) Invite(ctx context.Context, principal auth.Principal, input auth.Invitation, requestID string) (auth.User, bool, error) {
	if err := manageUsers(principal); err != nil {
		return auth.User{}, false, err
	}
	email, valid := auth.NormalizeEmail(input.Email)
	input.Email = email
	input.Name = strings.TrimSpace(input.Name)
	fields := validateField(nil, "email", "Enter a valid email address.", valid)
	fields = validateField(fields, "name", "Enter a name between 1 and 200 characters.", validName(input.Name))
	fields = validateField(fields, "role", "Must be tech, lead, or admin.", input.Role.Valid())
	fields = validateField(fields, "id", "Must be a UUIDv7.", !input.ID.IsZero() && input.ID.String()[14] == '7')
	if err := validate(fields); err != nil {
		return auth.User{}, false, err
	}
	return i.repo.InviteUser(ctx, principal, input, requestID)
}

func (i *Identity) Update(ctx context.Context, principal auth.Principal, input auth.UserUpdate, requestID string) (auth.User, error) {
	if err := manageUsers(principal); err != nil {
		return auth.User{}, err
	}
	p := input.Patch
	fields := validateField(nil, "body", "Provide a name, role, or active status.", p.Name != nil || p.Role != nil || p.Active != nil)
	if p.Name != nil {
		name := strings.TrimSpace(*p.Name)
		input.Patch.Name = &name
		fields = validateField(fields, "name", "Enter a name between 1 and 200 characters.", validName(name))
	}
	if p.Role != nil {
		fields = validateField(fields, "role", "Must be tech, lead, or admin.", p.Role.Valid())
	}
	if err := validate(fields); err != nil {
		return auth.User{}, err
	}
	return i.repo.UpdateUser(ctx, principal, input, requestID)
}

func validName(name string) bool {
	return name != "" && !strings.ContainsRune(name, 0) && utf8.RuneCountInString(name) <= 200
}

func manageUsers(principal auth.Principal) error {
	return auth.Require(principal, auth.ManageUsers, auth.Resource{TenantID: principal.TenantID})
}
