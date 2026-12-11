package store_test

import (
	"bufio"
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/nyashahama/ductdelta-app/internal/app"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/store"
	"github.com/nyashahama/ductdelta-app/internal/testkit"
	"github.com/nyashahama/ductdelta-app/internal/web"
)

func TestStreamsCloseAfterDeviceRevocation(t *testing.T) {
	pg := testkit.StartPostgres(t)
	ctx := t.Context()
	if err := store.MigrateUp(ctx, pg.OwnerDSN); err != nil {
		t.Fatal(err)
	}
	owner := connectOwner(t, ctx, pg.OwnerDSN)
	f := seedServiceFixture(t, ctx, owner, "Synthetic stream")
	pool, err := store.OpenPool(ctx, pg.AppDSN, 0, 4)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	hub, err := store.OpenNotifyHub(ctx, pg.AppDSN)
	if err != nil {
		t.Fatal(err)
	}
	defer hub.Close()
	creds, err := auth.NewCredentials([]byte(strings.Repeat("t", 32)))
	if err != nil {
		t.Fatal(err)
	}
	identity := app.NewIdentity(store.NewIdentity(pool, nil), creds)
	sessions := store.NewSessions(pool)
	diag := app.NewDiagnosis(sessions, nil, ctx, nil)
	sessionID, _ := domain.ParseSessionID(f.session)
	mux := web.NewMux(nil)
	web.RegisterField(mux, app.NewField(store.NewField(pool)), creds, web.FieldFeatures{Diagnosis: diag, Sessions: hub, Identity: identity})
	web.RegisterSessions(mux, diag, hub, web.Principal)
	httpServer := httptest.NewServer(web.Authenticate(identity, creds, mux))
	defer httpServer.Close()
	for _, c := range []struct {
		path string
		kind auth.SessionKind
	}{{"/v1/sessions/", auth.Bearer}, {"/app/sessions/", auth.Cookie}} {
		t.Run(string(c.kind), func(t *testing.T) {
			token, err := creds.NewToken()
			if err != nil {
				t.Fatal(err)
			}
			hash, err := auth.TokenHash(token)
			if err != nil {
				t.Fatal(err)
			}
			id := uuidText(t, ctx, owner)
			runSQL(t, ctx, owner, "INSERT INTO auth_sessions(id,tenant_id,user_id,token_hash,kind,expires_at,absolute_expires_at) VALUES($1,$2,$3,$4,$5,now()+interval '5 minutes',now()+interval '1 hour')", id, f.tenant, f.user, hash[:], string(c.kind))
			reqCtx, cancel := context.WithTimeout(t.Context(), 6*time.Second)
			defer cancel()
			req, err := http.NewRequestWithContext(reqCtx, "GET", httpServer.URL+c.path+f.session+"/stream", nil)
			if err != nil {
				t.Fatal(err)
			}
			if c.kind == auth.Cookie {
				req.AddCookie(&http.Cookie{Name: "dd_session", Value: token})
			} else {
				req.Header.Set("Authorization", "Bearer "+token)
			}
			resp, err := httpServer.Client().Do(req)
			if err != nil {
				t.Fatal(err)
			}
			defer func() { _ = resp.Body.Close() }()
			if resp.StatusCode != 200 || resp.Header.Get("Content-Type") != "text/event-stream" {
				t.Fatal(resp.StatusCode, resp.Header)
			}
			active, err := identity.Authenticate(ctx, token, c.kind)
			if err != nil {
				t.Fatal(err)
			}
			if err := identity.Revoke(ctx, active.Principal, active.Principal.SessionID, "stream-revoked"); err != nil {
				t.Fatal(err)
			}
			if err := sessions.StepProgress(ctx, sessionID, "reading_pages"); err != nil {
				t.Fatal(err)
			}
			line, err := bufio.NewReader(resp.Body).ReadString('\n')
			if !errors.Is(err, io.EOF) || line != "" {
				t.Fatalf("revoked %s stream remained open: %q, %v", c.kind, line, err)
			}
		})
	}
}
