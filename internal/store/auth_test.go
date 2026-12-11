package store_test

import (
	"context"
	"errors"
	"fmt"
	"net/netip"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/nyashahama/ductdelta-app/internal/app"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/store"
	"github.com/nyashahama/ductdelta-app/internal/testkit"
)

type capturedEmail struct {
	messages []domain.EmailMessage
	err      error
}

func (q *capturedEmail) Insert(_ context.Context, _ pgx.Tx, message domain.EmailMessage) error {
	q.messages = append(q.messages, message)
	return q.err
}

func newIdentityTest(t *testing.T) (*app.Identity, *pgx.Conn, *capturedEmail, []byte) {
	t.Helper()
	ctx := t.Context()
	db := testkit.StartPostgres(t)
	if err := store.MigrateUp(ctx, db.OwnerDSN); err != nil {
		t.Fatal(err)
	}
	owner, err := pgx.Connect(ctx, db.OwnerDSN)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = owner.Close(context.Background()) })
	pool, err := store.OpenPool(ctx, db.AppDSN, 0, 10)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	queue := &capturedEmail{}
	secret := []byte(strings.Repeat("x", 32))
	credentials, err := auth.NewCredentials(secret)
	if err != nil {
		t.Fatal(err)
	}
	identity := app.NewIdentity(store.NewIdentity(pool, queue), credentials)
	return identity, owner, queue, secret
}

func TestIdentityEmailAndDevices(t *testing.T) {
	ctx := t.Context()
	identity, owner, queue, secret := newIdentityTest(t)
	if _, err := owner.Exec(ctx, `WITH t AS (INSERT INTO tenants (name) VALUES ('Synthetic tenant') RETURNING id)
		INSERT INTO users (tenant_id, email, name, role) SELECT id, 'tech@example.test', 'Synthetic technician', 'tech' FROM t`); err != nil {
		t.Fatal(err)
	}
	meta := app.RequestMeta{IP: netip.MustParseAddr("192.0.2.4"), RequestID: "identity-test"}
	if err := identity.RequestCode(ctx, "unknown@example.test", meta); err != nil || len(queue.messages) != 0 {
		t.Fatalf("Unknown account: error %v, %d emails queued", err, len(queue.messages))
	}
	if err := identity.RequestCode(ctx, " TECH@example.test ", meta); err != nil {
		t.Fatal(err)
	}
	if len(queue.messages) != 1 {
		t.Fatalf("got %d queued emails", len(queue.messages))
	}
	code, err := auth.OpenCode(secret, queue.messages[0].Vars["SealedCode"])
	if err != nil {
		t.Fatal(err)
	}

	var wait sync.WaitGroup
	events := make(chan app.SignIn, 2)
	for range 2 {
		wait.Go(func() {
			signed, err := identity.VerifyCode(ctx, "tech@example.test", code, "mobile", meta)
			if err == nil {
				events <- signed
			} else if !errors.Is(err, domain.ErrInvalidCode) {
				t.Errorf("ExchangeCode returned %v", err)
			}
		})
	}
	wait.Wait()
	close(events)
	if len(events) != 1 {
		t.Fatalf("parallel code redemption issued %d sessions", len(events))
	}
	session := <-events
	if _, err := identity.Authenticate(ctx, session.Token, auth.Cookie); !errors.Is(err, domain.ErrUnauthenticated) {
		t.Fatalf("Bearer used as cookie: %v", err)
	}
	devices, err := identity.Devices(ctx, session.Principal)
	if err != nil || len(devices) != 1 || !devices[0].Current {
		t.Fatalf("ListDevices = %+v, %v", devices, err)
	}
	if err := identity.Revoke(ctx, session.Principal, devices[0].ID, meta.RequestID); err != nil {
		t.Fatal(err)
	}
	if _, err := identity.Authenticate(ctx, session.Token, auth.Bearer); !errors.Is(err, domain.ErrUnauthenticated) {
		t.Fatalf("revoked token authenticated: %v", err)
	}
}

func TestIdentityRateLimitsUnknownAddresses(t *testing.T) {
	ctx := t.Context()
	identity, _, _, _ := newIdentityTest(t)
	ip := netip.MustParseAddr("192.0.2.2")
	for range 5 {
		if err := identity.RequestCode(ctx, "unknown@example.test", app.RequestMeta{IP: ip}); err != nil {
			t.Fatal(err)
		}
	}
	if err := identity.RequestCode(ctx, "UNKNOWN@example.test", app.RequestMeta{IP: netip.MustParseAddr("192.0.2.3")}); !errors.Is(err, domain.ErrRateLimited) {
		t.Fatalf("sixth issue attempt: %v", err)
	}
	for j := range 15 {
		address := fmt.Sprintf("unknown%d@example.test", j)
		if err := identity.RequestCode(ctx, address, app.RequestMeta{IP: ip}); err != nil {
			t.Fatal(err)
		}
	}
	if err := identity.RequestCode(ctx, "other@example.test", app.RequestMeta{IP: ip}); !errors.Is(err, domain.ErrRateLimited) {
		t.Fatalf("21st issue attempt from the same IP: %v", err)
	}

	for range 5 {
		_, err := identity.VerifyCode(ctx, "unknown@example.test", "000000", "mobile", app.RequestMeta{IP: ip})
		if !errors.Is(err, domain.ErrInvalidCode) {
			t.Fatalf("unknown account returned %v", err)
		}
	}
	if _, err := identity.VerifyCode(ctx, "unknown@example.test", "000000", "mobile", app.RequestMeta{IP: ip}); !errors.Is(err, domain.ErrRateLimited) {
		t.Fatalf("sixth verification attempt: %v", err)
	}
}

// Someone who knows an address can exhaust its hourly code limit, but not for
// devices that signed in to that address before.
func TestIdentityKnownDevicesSurviveSignInFlooding(t *testing.T) {
	ctx := t.Context()
	identity, owner, queue, secret := newIdentityTest(t)
	if _, err := owner.Exec(ctx, `WITH t AS (INSERT INTO tenants (name) VALUES ('Synthetic tenant') RETURNING id)
		INSERT INTO users (tenant_id, email, name, role) SELECT id, 'tech@example.test', 'Synthetic technician', 'tech' FROM t`); err != nil {
		t.Fatal(err)
	}
	device := app.RequestMeta{IP: netip.MustParseAddr("192.0.2.10")}
	if err := identity.RequestCode(ctx, "tech@example.test", device); err != nil {
		t.Fatal(err)
	}
	code, err := auth.OpenCode(secret, queue.messages[len(queue.messages)-1].Vars["SealedCode"])
	if err != nil {
		t.Fatal(err)
	}
	signed, err := identity.VerifyCode(ctx, "tech@example.test", code, "mobile", device)
	if err != nil || signed.DeviceProof == "" {
		t.Fatalf("sign-in = %q, %v", signed.DeviceProof, err)
	}
	device.DeviceProof = signed.DeviceProof

	// An attacker floods the address from other networks, and with a stolen proof for another address.
	credentials, _ := auth.NewCredentials(secret)
	foreign := credentials.DeviceProof("attacker@example.test", time.Now())
	for i := range 4 {
		if err := identity.RequestCode(ctx, "tech@example.test", app.RequestMeta{IP: netip.AddrFrom4([4]byte{198, 51, 100, byte(i)}), DeviceProof: foreign}); err != nil {
			t.Fatal(err)
		}
	}
	if err := identity.RequestCode(ctx, "tech@example.test", app.RequestMeta{IP: netip.MustParseAddr("198.51.100.9")}); !errors.Is(err, domain.ErrRateLimited) {
		t.Fatalf("unknown device past the limit: %v", err)
	}
	for range 4 {
		if _, err := identity.VerifyCode(ctx, "tech@example.test", "000000", "mobile", app.RequestMeta{IP: netip.MustParseAddr("198.51.100.9")}); !errors.Is(err, domain.ErrInvalidCode) {
			t.Fatalf("attacker guess: %v", err)
		}
	}
	if _, err := identity.VerifyCode(ctx, "tech@example.test", "000000", "mobile", app.RequestMeta{IP: netip.MustParseAddr("198.51.100.9")}); !errors.Is(err, domain.ErrRateLimited) {
		t.Fatalf("unknown device past the verification limit: %v", err)
	}

	// The known device still gets and redeems a code, within its own limit.
	if err := identity.RequestCode(ctx, "tech@example.test", device); err != nil {
		t.Fatalf("known device was locked out: %v", err)
	}
	code, err = auth.OpenCode(secret, queue.messages[len(queue.messages)-1].Vars["SealedCode"])
	if err != nil {
		t.Fatal(err)
	}
	if _, err := identity.VerifyCode(ctx, "tech@example.test", code, "mobile", device); err != nil {
		t.Fatalf("known device could not verify: %v", err)
	}
	for range 4 {
		if err := identity.RequestCode(ctx, "tech@example.test", device); err != nil {
			t.Fatal(err)
		}
	}
	if err := identity.RequestCode(ctx, "tech@example.test", device); !errors.Is(err, domain.ErrRateLimited) {
		t.Fatalf("known device past its own limit: %v", err)
	}
}

func TestIdentityAdminBoundaries(t *testing.T) {
	ctx := t.Context()
	identity, owner, queue, secret := newIdentityTest(t)
	var first, second, tenant, another, lead string
	err := owner.QueryRow(ctx, `WITH t AS (INSERT INTO tenants (name) VALUES ('One') RETURNING id),
		two AS (INSERT INTO tenants (name) VALUES ('Two') RETURNING id),
		first AS (INSERT INTO users (tenant_id, email, name, role) SELECT id, 'first@example.test', 'First', 'admin' FROM t RETURNING id),
		second AS (INSERT INTO users (tenant_id, email, name, role) SELECT id, 'second@example.test', 'Second', 'admin' FROM t RETURNING id),
		another AS (INSERT INTO users (tenant_id, email, name, role) SELECT id, 'another@example.test', 'Another', 'admin' FROM two RETURNING id),
		lead AS (INSERT INTO users (tenant_id, email, name, role) SELECT id, 'lead@example.test', 'Lead', 'lead' FROM t RETURNING id)
		SELECT first.id::text, second.id::text, t.id::text, another.id::text, lead.id::text
		FROM first, second, t, another, lead`).Scan(&first, &second, &tenant, &another, &lead)
	if err != nil {
		t.Fatal(err)
	}
	tenantID, _ := domain.ParseTenantID(tenant)
	firstID, _ := domain.ParseUserID(first)
	secondID, _ := domain.ParseUserID(second)
	anotherID, _ := domain.ParseUserID(another)
	leadID, _ := domain.ParseUserID(lead)
	actor := auth.Principal{UserID: firstID, TenantID: tenantID, Role: auth.Admin}
	leadActor := auth.Principal{UserID: leadID, TenantID: tenantID, Role: auth.Lead}
	if _, err := identity.Users(ctx, leadActor, domain.UserID{}, 20); !errors.Is(err, domain.ErrForbidden) {
		t.Fatalf("lead requested user list: %v", err)
	}
	before, err := identity.Users(ctx, actor, domain.UserID{}, 20)
	if err != nil || len(before) != 3 {
		t.Fatalf("tenant list returned %d users, %v", len(before), err)
	}
	name := "Renamed"
	if _, err := identity.Update(ctx, actor, auth.UserUpdate{ID: anotherID, Version: 1, Patch: auth.UserPatch{Name: &name}}, "cross-tenant"); !errors.Is(err, domain.ErrNotFound) {
		t.Fatalf("cross-tenant update: %v", err)
	}
	active := false
	if _, err := identity.Update(ctx, actor, auth.UserUpdate{ID: actor.UserID, Version: 1, Patch: auth.UserPatch{Active: &active}}, "self"); !errors.Is(err, domain.ErrInvalidTransition) {
		t.Fatalf("self-deactivation: %v", err)
	}
	invitedID, _ := domain.ParseUserID("01999724-7596-7707-8a20-fd53f31d5cae")
	key, _ := domain.ParseIdempotencyKey("01999724-7596-7707-8a20-fd53f31d5caf")
	invite := auth.Invitation{ID: invitedID, Email: "invite@example.test", Name: "Invited Technician", Role: auth.Tech}
	queue.err = errors.New("queue temporarily down")
	if _, _, err := identity.Invite(ctx, actor, invite, "queue-down"); err == nil {
		t.Fatal("invited user without a durable queue")
	}
	queue.err = nil
	queue.messages = nil
	newUser, created, err := identity.Invite(ctx, actor, invite, "invite")
	if err != nil || !created || newUser.ID != invitedID {
		t.Fatalf("invite returned %+v, %t, %v", newUser, created, err)
	}
	update := auth.UserUpdate{ID: invitedID, Version: 1, IdempotencyKey: key, Patch: auth.UserPatch{Name: &name}}
	updated, err := identity.Update(ctx, actor, update, "patch")
	if err != nil || updated.Version != 2 {
		t.Fatalf("patch returned %+v, %v", updated, err)
	}
	retry, err := identity.Update(ctx, actor, update, "patch-retry")
	if err != nil || retry != updated {
		t.Fatalf("retry returned %+v, %v", retry, err)
	}
	otherName := "Different"
	update.Patch.Name = &otherName
	if _, err := identity.Update(ctx, actor, update, "mismatched-retry"); !errors.Is(err, domain.ErrIdempotencyMismatch) {
		t.Fatalf("mismatched retry returned %v", err)
	}
	replayed, created, err := identity.Invite(ctx, actor, invite, "invite-retry")
	if err != nil || created || replayed != updated || len(queue.messages) != 1 {
		t.Fatalf("replayed invite returned %+v, %t, %v with %d queued emails", replayed, created, err, len(queue.messages))
	}

	knownIP := app.RequestMeta{IP: netip.MustParseAddr("192.0.2.45")}
	if err := identity.RequestCode(ctx, "second@example.test", knownIP); err != nil {
		t.Fatal(err)
	}
	code, err := auth.OpenCode(secret, queue.messages[len(queue.messages)-1].Vars["SealedCode"])
	if err != nil {
		t.Fatal(err)
	}
	signed, err := identity.VerifyCode(ctx, "second@example.test", code, "mobile", knownIP)
	if err != nil {
		t.Fatal(err)
	}
	if err := identity.Revoke(ctx, actor, signed.Principal.SessionID, "revoke-foreign-device"); !errors.Is(err, domain.ErrNotFound) {
		t.Fatalf("admin revoked a different user's device: %v", err)
	}
	if _, err := identity.Update(ctx, actor, auth.UserUpdate{ID: secondID, Version: 1, Patch: auth.UserPatch{Active: &active}}, "deactivate"); err != nil {
		t.Fatal(err)
	}
	if _, err := identity.Authenticate(ctx, signed.Token, auth.Bearer); !errors.Is(err, domain.ErrUnauthenticated) {
		t.Fatalf("deactivated account authenticated: %v", err)
	}
	tech := auth.Tech
	if _, err := identity.Update(ctx, actor, auth.UserUpdate{ID: firstID, Version: 1, Patch: auth.UserPatch{Role: &tech}}, "last-admin"); !errors.Is(err, domain.ErrInvalidTransition) {
		t.Fatalf("removed the last admin: %v", err)
	}

	var signs, updates int
	err = owner.QueryRow(ctx, `SELECT count(*) FILTER(WHERE action = 'sign_in'), count(*) FILTER(WHERE action = 'user_updated')
		FROM audit_log WHERE tenant_id = $1`, tenant).Scan(&signs, &updates)
	if err != nil || signs != 1 || updates != 2 {
		t.Fatalf("audit counts: sign ins %d updates %d error %v", signs, updates, err)
	}
}

// Addresses are unique across tenants, so an invite can reveal that one is in
// use elsewhere. Rejections are audited and capped so an admin cannot probe.
func TestIdentityInviteConflictsAreAuditedAndCapped(t *testing.T) {
	ctx := t.Context()
	identity, owner, queue, _ := newIdentityTest(t)
	var tenant, admin string
	if err := owner.QueryRow(ctx, `WITH t AS (INSERT INTO tenants (name) VALUES ('Probing tenant') RETURNING id)
		INSERT INTO users (tenant_id, email, name, role) SELECT id, 'admin@example.test', 'Synthetic admin', 'admin' FROM t
		RETURNING tenant_id::text, id::text`).Scan(&tenant, &admin); err != nil {
		t.Fatal(err)
	}
	if _, err := owner.Exec(ctx, `WITH t AS (INSERT INTO tenants (name) VALUES ('Other tenant') RETURNING id)
		INSERT INTO users (tenant_id, email, name, role) SELECT id, 'elsewhere@example.test', 'Synthetic tech', 'tech' FROM t`); err != nil {
		t.Fatal(err)
	}
	tenantID, _ := domain.ParseTenantID(tenant)
	adminID, _ := domain.ParseUserID(admin)
	actor := auth.Principal{UserID: adminID, TenantID: tenantID, Role: auth.Admin}
	invite := func(email string) error {
		id, _ := domain.ParseUserID(uuidText(t, ctx, owner))
		_, _, err := identity.Invite(ctx, actor, auth.Invitation{ID: id, Email: email, Name: "Synthetic", Role: auth.Tech}, "probe")
		return err
	}
	for range 10 {
		if err := invite("elsewhere@example.test"); !errors.Is(err, domain.ErrConflict) {
			t.Fatalf("invite of an address in use = %v", err)
		}
	}
	var audited int
	if err := owner.QueryRow(ctx, `SELECT count(*) FROM audit_log WHERE tenant_id=$1 AND action='user_invite_rejected'
		AND detail->>'email'='elsewhere@example.test' AND user_id=$2`, tenant, admin).Scan(&audited); err != nil || audited != 10 {
		t.Fatalf("audited %d rejected invites, %v", audited, err)
	}
	// Past the cap every invite waits, so the answer reveals nothing about the address.
	for _, email := range []string{"elsewhere@example.test", "fresh@example.test"} {
		if err := invite(email); !errors.Is(err, domain.ErrRateLimited) {
			t.Fatalf("invite of %s past the cap = %v", email, err)
		}
	}
	if len(queue.messages) != 0 {
		t.Fatalf("queued %d invitation emails", len(queue.messages))
	}
}
