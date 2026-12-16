//go:build browser

package main

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os/exec"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/nyashahama/ductdelta-app/internal/app"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/store"
	"github.com/nyashahama/ductdelta-app/internal/testkit"
)

// TestWorkspaceAccessibility runs axe and keyboard checks with a real web session.
func TestWorkspaceAccessibility(t *testing.T) {
	pg := testkit.StartPostgres(t)
	ctx := t.Context()
	if err := store.MigrateUp(ctx, pg.OwnerDSN); err != nil {
		t.Fatal(err)
	}
	secret := bytes.Repeat([]byte("a"), 32)
	creds, err := auth.NewCredentials(secret)
	if err != nil {
		t.Fatal(err)
	}
	pool, err := store.OpenPool(ctx, pg.AppDSN, 0, 3)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	queue, err := store.NewEmailQueue(pool)
	if err != nil {
		t.Fatal(err)
	}
	identity := app.NewIdentity(store.NewIdentity(pool, queue), creds)
	owner, err := pgx.Connect(ctx, pg.OwnerDSN)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = owner.Close(context.Background()) }()
	// Independent administrators exercise the two device layouts at browser-test
	// speed with production rate limits enabled for each account.
	var accounts []map[string]string
	for _, email := range []string{"mobile@example.test", "desktop@example.test"} {
		if _, err := store.ProvisionTenant(ctx, pg.OwnerDSN, store.TenantSetup{Name: "Browser fixture", AdminName: "Synthetic operator", AdminEmail: email, TimeZone: "UTC", Units: "metric", Budget: "10"}); err != nil {
			t.Fatal(err)
		}
		techEmail := "tech-" + email
		if _, err := owner.Exec(ctx, `INSERT INTO users(id,tenant_id,email,name,role)
			SELECT uuidv7(),tenant_id,'tech-'||email,'Avery','tech' FROM users WHERE email=$1
			UNION ALL SELECT uuidv7(),tenant_id,'other-'||email,'Jordan','tech' FROM users WHERE email=$1
			UNION ALL SELECT uuidv7(),tenant_id,'lead-'||email,'Lead','lead' FROM users WHERE email=$1`, email); err != nil {
			t.Fatal(err)
		}
		getCode := func(email string) string {
			if err := identity.RequestCode(ctx, email, app.RequestMeta{}); err != nil {
				t.Fatal(err)
			}
			var sealed string
			if err := owner.QueryRow(ctx, "SELECT args->'vars'->>'SealedCode' FROM river.river_job WHERE kind='send_email' AND args->>'template'='sign_in_code' AND args->>'to'=$1", email).Scan(&sealed); err != nil {
				t.Fatal(err)
			}
			code, err := auth.OpenCode(secret, sealed)
			if err != nil {
				t.Fatal(err)
			}
			return code
		}
		accounts = append(accounts, map[string]string{
			"email": email, "code": getCode(email),
			"tech": techEmail, "techCode": getCode(techEmail),
			"lead": "lead-" + email, "leadCode": getCode("lead-" + email),
		})
	}
	if _, err := owner.Exec(ctx, `WITH fixture_site AS (
		INSERT INTO sites (id,tenant_id,name) SELECT uuidv7(),id,'Synthetic shop' FROM tenants RETURNING id,tenant_id
	) INSERT INTO assets (id,tenant_id,site_id,manufacturer_text,model_text)
	  SELECT uuidv7(),tenant_id,id,'Fixture','Bench' FROM fixture_site`); err != nil {
		t.Fatal(err)
	}
	if _, err := owner.Exec(ctx, `WITH sample AS (
		SELECT uuidv7() AS id, tenant_id, id AS user_id FROM users WHERE role='admin'
	) INSERT INTO exports(id,tenant_id,requested_by,status,archive_key,archive_sha256,expires_at)
	  SELECT id,tenant_id,user_id,'ready','t/'||tenant_id||'/exports/'||id||'.tar.gz',
	    sha256('Synthetic browser archive'::bytea),now()+interval '7 days' FROM sample`); err != nil {
		t.Fatal(err)
	}
	credentials, err := json.Marshal(accounts)
	if err != nil {
		t.Fatal(err)
	}
	objects := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		t.Errorf("unexpected object request during page rendering: %s", r.Method)
		w.WriteHeader(http.StatusNotFound)
	}))
	defer objects.Close()
	base, _ := startPrivateServer(t, pg.AppDSN, secret, "BLOB_ENDPOINT="+objects.URL,
		"BLOB_BUCKET=fixture", "BLOB_ACCESS_KEY=fixture", "BLOB_SECRET_KEY=fixture")
	// #nosec G204 -- the executable and script are fixed and the URL is a local test server.
	cmd := exec.CommandContext(ctx, "python3", "../../scripts/workspace-accessibility.py", base)
	cmd.Stdin = bytes.NewReader(credentials)
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("accessibility check: %v\n%s", err, out)
	}
	t.Logf("%s", out)
}
