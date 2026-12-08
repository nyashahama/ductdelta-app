package main

import (
	"bytes"
	"context"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/exec"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/store"
	"github.com/nyashahama/ductdelta-app/internal/testkit"
)

func TestServerSurvivesOfflineReplayAfterKill(t *testing.T) {
	if os.Getenv("DUCTDELTA_TEST_SERVER_CHILD") == "1" {
		if err := run(slog.Default()); err != nil {
			t.Fatal(err)
		}
		return
	}
	pg := testkit.StartPostgres(t)
	ctx := t.Context()
	if err := store.MigrateUp(ctx, pg.OwnerDSN); err != nil {
		t.Fatal(err)
	}
	const email = "restart@example.test"
	_, err := store.ProvisionTenant(ctx, pg.OwnerDSN, store.TenantSetup{Name: "Synthetic Restart", AdminName: "Field Tester", AdminEmail: email, TimeZone: "UTC", Units: "metric", Budget: "10"})
	if err != nil {
		t.Fatal(err)
	}
	c, err := pgx.Connect(ctx, pg.OwnerDSN)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = c.Close(context.Background()) }()
	secret := bytes.Repeat([]byte("r"), 32)
	base, kill := startPrivateServer(t, pg.AppDSN, secret)
	token := ""
	call := func(path, body string, want int) []byte {
		t.Helper()
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, base+path, strings.NewReader(body))
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Content-Type", "application/json")
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = res.Body.Close() }()
		data, err := io.ReadAll(res.Body)
		if err != nil || res.StatusCode != want {
			t.Fatalf("%s status=%d: %s (%v)", path, res.StatusCode, data, err)
		}
		return data
	}
	call("/v1/auth/email/start", `{"email":"restart@example.test"}`, 202)
	var sealed string
	if err := c.QueryRow(ctx, `SELECT args->'vars'->>'SealedCode' FROM river.river_job WHERE kind='send_email' AND args->>'template'='sign_in_code'`).Scan(&sealed); err != nil {
		t.Fatal(err)
	}
	code, err := auth.OpenCode(secret, sealed)
	if err != nil {
		t.Fatal(err)
	}
	var login struct{ Token string }
	if err := json.Unmarshal(call("/v1/auth/email/verify", fmt.Sprintf(`{"email":%q,"code":%q,"client":"mobile"}`, email, code), 200), &login); err != nil || login.Token == "" {
		t.Fatal("sign-in failed", err)
	}
	token = login.Token
	id := uuid.Must(uuid.NewV7()).String()
	payload := fmt.Sprintf(`{"mutations":[{"id":%q,"resource_id":%q,"method":"POST","path":"/v1/jobs","body":{"id":%q,"reported_fault":"Synthetic fixture"}}]}`, uuid.Must(uuid.NewV7()).String(), id, id)
	replay := func(want int) {
		t.Helper()
		var sync struct {
			Results []struct {
				Status int
				Body   struct{ ID string }
			}
		}
		raw := call("/v1/sync", payload, 200)
		if err := json.Unmarshal(raw, &sync); err != nil || len(sync.Results) != 1 || sync.Results[0].Status != want || sync.Results[0].Body.ID != id {
			t.Fatalf("sync response=%s error=%v", raw, err)
		}
	}
	replay(201)
	otherID := uuid.Must(uuid.NewV7()).String()
	call("/v1/jobs", fmt.Sprintf(`{"id":%q,"reported_fault":"Second synthetic job"}`, otherID), 201)

	edits, batch := queuedOfflineEdits(t, id, otherID)
	killDuringOfflineBatch(t, c, base, token, batch, id, otherID, kill)
	pg.RestartAfterCrash(t)
	base, _ = startPrivateServer(t, pg.AppDSN, secret)
	replay(200)
	recovered, err := pgx.Connect(ctx, pg.OwnerDSN)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = recovered.Close(context.Background()) }()
	checkOfflineState(t, recovered, id, otherID, editsPerJob+1, 1, editsPerJob)
	started := time.Now()
	resumed := call("/v1/sync", batch, 200)
	elapsed := time.Since(started)
	checkOfflineResults(t, resumed, edits)
	if again := call("/v1/sync", batch, 200); !bytes.Equal(again, resumed) {
		t.Fatal("replaying the completed batch changed an acknowledged result")
	}
	checkOfflineState(t, recovered, id, otherID, editsPerJob+1, editsPerJob+1, len(edits))
	t.Logf("Recovered %d committed edits and applied the remaining %d in one %s loopback replay. A second replay returned the same responses and left %d receipts.", editsPerJob, len(edits)-editsPerJob, elapsed.Round(time.Millisecond), len(edits))
}

// startPrivateServer runs the real server binary entry point on loopback.
func startPrivateServer(t *testing.T, runtimeDSN string, secret []byte, extraEnv ...string) (string, func()) {
	t.Helper()
	address := func() string {
		l, err := net.Listen("tcp4", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		a := l.Addr().String()
		if err := l.Close(); err != nil {
			t.Fatal(err)
		}
		return a
	}
	addr := address()
	bin, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	// #nosec G204 -- launch this test executable as a fresh server process.
	cmd := exec.CommandContext(t.Context(), bin, "-test.run=^TestServerSurvivesOfflineReplayAfterKill$")
	cmd.Env = []string{"DUCTDELTA_TEST_SERVER_CHILD=1", "DATABASE_URL=" + runtimeDSN, "DB_MIN_CONNS=0", "HTTP_ADDR=" + addr, "METRICS_ADDR=" + address(), "BASE_URL=http://" + addr, "AUTH_CODE_SECRET=" + hex.EncodeToString(secret)}
	cmd.Env = append(cmd.Env, extraEnv...)
	var logs bytes.Buffer
	cmd.Stderr = &logs
	cmd.Stdout = &logs
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	finished := false
	kill := func() {
		if !finished {
			_ = cmd.Process.Kill()
			_ = cmd.Wait()
			finished = true
		}
	}
	t.Cleanup(kill)
	base := "http://" + addr
	client := http.Client{Timeout: time.Second}
	for start := time.Now(); time.Since(start) < 10*time.Second; {
		res, err := client.Get(base + "/readyz")
		if err == nil {
			_ = res.Body.Close()
			if res.StatusCode == 200 {
				return base, kill
			}
		}
		time.Sleep(25 * time.Millisecond)
	}
	kill()
	t.Fatalf("server readiness failed: %s", logs.String())
	return "", nil
}
