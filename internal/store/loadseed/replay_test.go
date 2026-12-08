package loadseed

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/store"
	"github.com/nyashahama/ductdelta-app/internal/testkit"
)

func TestReplayStartsWithFreshWatcherCardsAndPreservesHistory(t *testing.T) {
	ctx := t.Context()
	cluster := testkit.StartPostgres(t)
	if err := store.MigrateUp(ctx, cluster.OwnerDSN); err != nil {
		t.Fatal(err)
	}
	conn, err := pgx.Connect(ctx, cluster.OwnerDSN)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = conn.Close(context.Background()) }()
	manufacturer := newID()
	if _, err := conn.Exec(ctx, "INSERT INTO manufacturers(id,name) VALUES($1,'Synthetic')", manufacturer); err != nil {
		t.Fatal(err)
	}
	credentials, err := auth.NewCredentials(make([]byte, 32))
	if err != nil {
		t.Fatal(err)
	}
	tenant, err := seedTenant(ctx, conn, credentials, Profile{Tenants: 1, UsersPerTenant: 3, WatchersPerTenant: 2}, manufacturer, 0)
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(t.TempDir(), "fixture.json")
	original := Fixture{Tenants: []Tenant{tenant}}
	save := func(f Fixture) {
		t.Helper()
		b, err := json.Marshal(f)
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, b, 0600); err != nil {
			t.Fatal(err)
		}
	}
	read := func() Fixture {
		t.Helper()
		b, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		var f Fixture
		if err := json.Unmarshal(b, &f); err != nil {
			t.Fatal(err)
		}
		return f
	}
	advance := func(id string) {
		t.Helper()
		_, err := conn.Exec(ctx, `WITH used AS (UPDATE sessions SET next_seq=next_seq+1 WHERE id=$1
			RETURNING id,tenant_id,started_by,next_seq-1 AS seq)
			INSERT INTO session_events(id,tenant_id,session_id,seq,actor,actor_user_id,kind,payload)
			SELECT uuidv7(),tenant_id,id,seq,'tech',started_by,'answer','{"v":1,"for_card_seq":2,"text":"Observed"}'::jsonb FROM used`, id)
		if err != nil {
			t.Fatal(err)
		}
	}
	old := tenant.Accounts[0].SessionID
	advance(old)
	save(original)
	// A retained corpus can outlive both bearer deadlines before the next run.
	if _, err := conn.Exec(ctx, "UPDATE auth_sessions SET expires_at=now()-interval '2 hours', absolute_expires_at=now()-interval '1 hour'"); err != nil {
		t.Fatal(err)
	}
	var replacement string
	for attempt := range 2 {
		if err := prepareReplay(ctx, conn, path); err != nil {
			t.Fatal(err)
		}
		var usable int
		if err := conn.QueryRow(ctx, `SELECT count(*) FROM auth_sessions s
			CROSS JOIN LATERAL resolve_auth_session(s.token_hash) identity
			WHERE identity.session_id=s.id AND s.expires_at>now()+interval '1 hour'`).Scan(&usable); err != nil || usable != len(tenant.Accounts) {
			t.Fatalf("after replay, %d of %d seeded accounts can authenticate for the full run: %v", usable, len(tenant.Accounts), err)
		}
		accounts := read().Tenants[0].Accounts
		if accounts[0].SessionID == old || accounts[0].SessionID == "" || accounts[1] != tenant.Accounts[1] || accounts[2] != tenant.Accounts[2] {
			t.Fatalf("unexpected watcher selection on attempt %d", attempt)
		}
		if attempt == 1 && replacement != accounts[0].SessionID {
			t.Fatal("retry allocated another session after the earlier database commit")
		}
		replacement = accounts[0].SessionID
		save(original) // Simulate interruption between database commit and manifest replacement.
	}
	var oldEvents, freshEvents, sessions int
	if err := conn.QueryRow(ctx, `SELECT (SELECT count(*) FROM session_events WHERE session_id=$1),
		(SELECT count(*) FROM session_events WHERE session_id=$2),(SELECT count(*) FROM sessions)`, old, replacement).Scan(&oldEvents, &freshEvents, &sessions); err != nil || oldEvents != 3 || freshEvents != 2 || sessions != 3 {
		t.Fatalf("old events=%d fresh events=%d sessions=%d err=%v", oldEvents, freshEvents, sessions, err)
	}
	advance(replacement)
	bad := read()
	bad.Tenants[0].Accounts[1].Token = bad.Tenants[0].Accounts[0].Token
	save(bad)
	if err := prepareReplay(ctx, conn, path); err == nil {
		t.Fatal("accepted another technician's token")
	}
	if err := conn.QueryRow(ctx, "SELECT count(*) FROM sessions").Scan(&sessions); err != nil || sessions != 3 || read().Tenants[0].Accounts[0].SessionID != old {
		t.Fatalf("failed replay published a partial fixture: sessions=%d err=%v", sessions, err)
	}

	save(original)
	if _, err := conn.Exec(ctx, `UPDATE auth_sessions SET revoked_at=now()
		WHERE user_id=(SELECT id FROM users WHERE email='load-000-002@example.test')`); err != nil {
		t.Fatal(err)
	}
	if err := prepareReplay(ctx, conn, path); err == nil {
		t.Fatal("accepted a revoked non-watcher credential")
	}
}
