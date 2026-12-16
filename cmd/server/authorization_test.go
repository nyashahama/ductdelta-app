package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/store"
	"github.com/nyashahama/ductdelta-app/internal/testkit"
)

// TestRoleRestrictedRoutesFollowTheAuthorizationMatrix drives the running server
// with one signed-in user per role. It covers every route that the matrix in
// design/10-security.md limits to leads or administrators: a lower role must
// receive 403, and a permitted role must get past authorization.
func TestRoleRestrictedRoutesFollowTheAuthorizationMatrix(t *testing.T) {
	pg := testkit.StartPostgres(t)
	ctx := t.Context()
	if err := store.MigrateUp(ctx, pg.OwnerDSN); err != nil {
		t.Fatal(err)
	}
	tenant, err := store.ProvisionTenant(ctx, pg.OwnerDSN, store.TenantSetup{Name: "Synthetic Matrix", AdminName: "Synthetic admin",
		AdminEmail: "matrix-admin@example.test", TimeZone: "UTC", Units: "metric", Budget: "10"})
	if err != nil {
		t.Fatal(err)
	}
	owner, err := pgx.Connect(ctx, pg.OwnerDSN)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = owner.Close(context.Background()) }()
	for _, user := range []struct{ email, role string }{{"matrix-lead@example.test", "lead"}, {"matrix-tech@example.test", "tech"}} {
		if _, err := owner.Exec(ctx, `INSERT INTO users (tenant_id,name,email,role) VALUES ($1,'Synthetic user',$2,$3)`,
			tenant.String(), user.email, user.role); err != nil {
			t.Fatal(err)
		}
	}
	secret := bytes.Repeat([]byte("m"), 32)
	base, _ := startPrivateServer(t, pg.AppDSN, secret)

	type credential struct{ bearer, cookie, csrf string }
	send := func(who credential, method, path, body string) (int, []byte, http.Header) {
		t.Helper()
		for attempt := 0; ; attempt++ {
			payload, contentType := body, "application/json"
			if form, ok := strings.CutPrefix(body, "form:"); ok {
				payload, contentType = form, "application/x-www-form-urlencoded"
			}
			req, err := http.NewRequestWithContext(ctx, method, base+path, strings.NewReader(payload))
			if err != nil {
				t.Fatal(err)
			}
			req.Header.Set("Content-Type", contentType)
			req.Header.Set("Idempotency-Key", uuid.Must(uuid.NewV7()).String())
			req.Header.Set("If-Match", `"1"`)
			if who.bearer != "" {
				req.Header.Set("Authorization", "Bearer "+who.bearer)
			}
			if who.cookie != "" {
				req.AddCookie(&http.Cookie{Name: "dd_session", Value: who.cookie})
				req.Header.Set("X-CSRF-Token", who.csrf)
			}
			res, err := http.DefaultClient.Do(req)
			if err != nil {
				t.Fatal(err)
			}
			data, err := io.ReadAll(res.Body)
			_ = res.Body.Close()
			if err != nil {
				t.Fatal(err)
			}
			// The per-user limiter allows short bursts; wait for it instead of failing.
			if res.StatusCode == http.StatusTooManyRequests && attempt < 20 {
				time.Sleep(600 * time.Millisecond)
				continue
			}
			return res.StatusCode, data, res.Header
		}
	}
	// Mobile clients use bearer tokens; the server-rendered pages accept only
	// the web session cookie with its CSRF proof.
	signIn := func(email, client string) credential {
		t.Helper()
		if status, data, _ := send(credential{}, http.MethodPost, "/v1/auth/email/start", fmt.Sprintf(`{"email":%q}`, email)); status != http.StatusAccepted {
			t.Fatalf("start %s = %d: %s", email, status, data)
		}
		var sealed string
		if err := owner.QueryRow(ctx, `SELECT args->'vars'->>'SealedCode' FROM river.river_job
			WHERE kind='send_email' AND args->>'template'='sign_in_code' AND args->>'to'=$1 ORDER BY id DESC LIMIT 1`, email).Scan(&sealed); err != nil {
			t.Fatal(err)
		}
		code, err := auth.OpenCode(secret, sealed)
		if err != nil {
			t.Fatal(err)
		}
		status, data, header := send(credential{}, http.MethodPost, "/v1/auth/email/verify", fmt.Sprintf(`{"email":%q,"code":%q,"client":%q}`, email, code, client))
		if status != http.StatusOK {
			t.Fatalf("verify %s = %d: %s", email, status, data)
		}
		if client == "web" {
			for _, cookie := range (&http.Response{Header: header}).Cookies() {
				if cookie.Name == "dd_session" && cookie.Value != "" && header.Get("X-CSRF-Token") != "" {
					return credential{cookie: cookie.Value, csrf: header.Get("X-CSRF-Token")}
				}
			}
			t.Fatalf("verify %s set no web session", email)
		}
		var login struct{ Token string }
		if json.Unmarshal(data, &login) != nil || login.Token == "" {
			t.Fatalf("verify %s returned no token: %s", email, data)
		}
		return credential{bearer: login.Token}
	}
	emails := map[auth.Role]string{auth.Tech: "matrix-tech@example.test", auth.Lead: "matrix-lead@example.test", auth.Admin: "matrix-admin@example.test"}
	mobile, web := map[auth.Role]credential{}, map[auth.Role]credential{}
	for role, email := range emails {
		mobile[role], web[role] = signIn(email, "mobile"), signIn(email, "web")
	}

	// Real records the technician can reach, so a refusal cannot come from a
	// failed lookup instead of the role check.
	var siteID, assetID string
	if err := owner.QueryRow(ctx, `WITH site AS (
		INSERT INTO sites (id,tenant_id,name) VALUES (uuidv7(),$1,'Synthetic site') RETURNING id,tenant_id
	) INSERT INTO assets (id,tenant_id,site_id,manufacturer_text,model_text)
	  SELECT uuidv7(),tenant_id,id,'Synthetic','Bench' FROM site RETURNING site_id::text,id::text`, tenant.String()).Scan(&siteID, &assetID); err != nil {
		t.Fatal(err)
	}
	jobID := uuid.Must(uuid.NewV7()).String()
	if status, data, _ := send(mobile[auth.Tech], http.MethodPost, "/v1/jobs",
		fmt.Sprintf(`{"id":%q,"asset_id":%q,"reported_fault":"Synthetic fault"}`, jobID, assetID)); status != http.StatusCreated {
		t.Fatalf("create job = %d: %s", status, data)
	}
	missing := func() string { return uuid.Must(uuid.NewV7()).String() }
	newID := missing
	form := func(values url.Values) string { return "form:" + values.Encode() }

	routes := []struct {
		minimum      auth.Role
		method, path string
		body         string
	}{
		// View all jobs and sessions in tenant; reopen job.
		{auth.Lead, "GET", "/admin", ""},
		{auth.Lead, "GET", "/v1/help", ""},
		{auth.Lead, "GET", "/admin/help", ""},
		{auth.Lead, "GET", "/admin/help/" + missing(), ""},
		{auth.Lead, "POST", "/admin/help/" + missing() + "/respond", form(url.Values{"action": {"acknowledge"}})},
		{auth.Lead, "GET", "/v1/help/" + missing(), ""},
		{auth.Lead, "POST", "/v1/help/" + missing() + "/respond", `{"action":"acknowledge"}`},
		{auth.Lead, "GET", "/admin/follow-ups", ""},
		{auth.Lead, "GET", "/admin/follow-ups/" + jobID, ""},
		{auth.Lead, "POST", "/admin/follow-ups/" + jobID, ""},
		{auth.Lead, "GET", "/admin/setup", ""},
		{auth.Lead, "POST", "/admin/setup/" + assetID + "/link", ""},
		{auth.Lead, "GET", "/admin/jobs/new", ""},
		{auth.Lead, "POST", "/admin/jobs/new", ""},
		{auth.Lead, "GET", "/admin/jobs/" + jobID + "/assign", ""},
		{auth.Lead, "POST", "/admin/jobs/" + jobID + "/assign", ""},
		{auth.Lead, "GET", "/admin/jobs", ""},
		{auth.Lead, "GET", "/admin/jobs/" + jobID, ""},
		{auth.Lead, "POST", "/admin/jobs/" + jobID + "/reopen", form(url.Values{"version": {"1"}, "idempotency_key": {newID()}, "reason": {"Synthetic"}})},
		{auth.Lead, "POST", "/v1/jobs/" + jobID + "/reopen", `{"reason":"Synthetic"}`},
		// Edit any fix record, review, override outcome.
		{auth.Lead, "GET", "/v1/fix-records", ""},
		{auth.Lead, "POST", "/v1/fix-records/" + missing() + "/review", `{"note":"Synthetic"}`},
		{auth.Lead, "GET", "/admin/fixes", ""},
		{auth.Lead, "GET", "/admin/fixes/" + missing(), ""},
		{auth.Lead, "POST", "/admin/fixes/" + missing(), ""},
		{auth.Lead, "POST", "/admin/fixes/" + missing() + "/review", form(url.Values{"version": {"1"}, "idempotency_key": {newID()}, "note": {"Synthetic"}})},
		// Edit sites; add equipment models to catalogue.
		{auth.Lead, "PATCH", "/v1/sites/" + siteID, `{"name":"Renamed site"}`},
		{auth.Lead, "GET", "/admin/sites", ""},
		{auth.Lead, "POST", "/admin/sites/" + siteID, form(url.Values{"version": {"1"}, "idempotency_key": {newID()}, "name": {"Renamed site"}})},
		{auth.Lead, "GET", "/admin/assets", ""},
		{auth.Lead, "GET", "/admin/assets/" + assetID, ""},
		{auth.Lead, "POST", "/admin/assets/" + assetID, ""},
		{auth.Lead, "POST", "/v1/equipment-models", fmt.Sprintf(`{"id":%q,"manufacturer":"Synthetic","family":"Matrix","model_pattern":"^MX","kind":"other"}`, newID())},
		{auth.Lead, "GET", "/admin/models", ""},
		{auth.Lead, "POST", "/admin/models", form(url.Values{"id": {newID()}, "manufacturer": {"Synthetic"}, "family": {"Matrix page"}, "kind": {"other"}, "model_prefix": {"MP"}, "example": {"MP-100"}})},
		// Upload, edit, retry, delete documents.
		{auth.Lead, "POST", "/v1/documents", fmt.Sprintf(`{"id":%q,"key":"t/%s/uploads/%s","title":"Synthetic","kind":"service","equipment_model_ids":[%q]}`, newID(), tenant, newID(), newID())},
		{auth.Lead, "PATCH", "/v1/documents/" + missing(), `{"title":"Synthetic"}`},
		{auth.Lead, "POST", "/v1/documents/" + missing() + "/retry", ""},
		{auth.Lead, "DELETE", "/v1/documents/" + missing(), ""},
		{auth.Lead, "GET", "/admin/documents", ""},
		{auth.Lead, "GET", "/admin/documents/new", ""},
		{auth.Lead, "GET", "/admin/documents/" + missing(), ""},
		// Manage users and roles.
		{auth.Admin, "GET", "/v1/users", ""},
		{auth.Admin, "POST", "/v1/users", fmt.Sprintf(`{"id":%q,"email":"matrix-new@example.test","name":"Synthetic","role":"tech"}`, newID())},
		{auth.Admin, "PATCH", "/v1/users/" + missing(), `{"name":"Synthetic"}`},
		{auth.Admin, "GET", "/admin/users", ""},
		{auth.Admin, "POST", "/admin/users", form(url.Values{"id": {newID()}, "email": {"matrix-page@example.test"}, "name": {"Synthetic"}, "role": {"tech"}})},
		{auth.Admin, "POST", "/admin/users/" + missing(), form(url.Values{"version": {"1"}, "idempotency_key": {newID()}, "name": {"Synthetic"}, "role": {"tech"}})},
		// Import CSV, request and download tenant exports.
		{auth.Admin, "POST", "/v1/imports", fmt.Sprintf(`{"id":%q,"kind":"sites","file_key":"t/%s/uploads/%s","mode":"dry_run"}`, newID(), tenant, newID())},
		{auth.Admin, "GET", "/v1/imports/" + missing(), ""},
		{auth.Admin, "GET", "/v1/exports", ""},
		{auth.Admin, "POST", "/v1/exports", fmt.Sprintf(`{"id":%q}`, newID())},
		{auth.Admin, "GET", "/v1/exports/" + missing(), ""},
		{auth.Admin, "GET", "/admin/imports/templates/jobs", ""},
		{auth.Admin, "GET", "/admin/exports/work-orders.csv", ""},
		{auth.Admin, "GET", "/admin/visits", ""},
		{auth.Admin, "GET", "/admin/visits/template.csv", ""},
		{auth.Admin, "POST", "/admin/visits", ""},
		{auth.Admin, "GET", "/admin/imports", ""},
		{auth.Admin, "GET", "/admin/imports/" + missing(), ""},
		{auth.Admin, "POST", "/admin/imports/" + missing() + "/apply", ""},
		{auth.Admin, "GET", "/admin/exports", ""},
		{auth.Admin, "POST", "/admin/exports", ""},
		{auth.Admin, "GET", "/admin/exports/" + missing(), ""},
	}
	rank := map[auth.Role]int{auth.Tech: 0, auth.Lead: 1, auth.Admin: 2}
	for _, route := range routes {
		for _, role := range []auth.Role{auth.Tech, auth.Lead, auth.Admin} {
			who := mobile[role]
			if !strings.HasPrefix(route.path, "/v1/") {
				who = web[role]
			}
			status, data, _ := send(who, route.method, route.path, route.body)
			allowed := rank[role] >= rank[route.minimum]
			switch {
			case !allowed && status != http.StatusForbidden:
				t.Errorf("%s %s as %s = %d, want 403: %.200s", route.method, route.path, role, status, data)
			case allowed && (status == http.StatusForbidden || status == http.StatusUnauthorized):
				t.Errorf("%s %s as %s = %d, want access: %.200s", route.method, route.path, role, status, data)
			}
		}
	}
}
