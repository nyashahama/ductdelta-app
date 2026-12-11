package main

import (
	"bytes"
	"context"
	"encoding/hex"
	"errors"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/store"
	"github.com/nyashahama/ductdelta-app/internal/testkit"
)

func TestServerSIGTERMDrainsTechnicianMutation(t *testing.T) {
	if os.Getenv("DUCTDELTA_TEST_SHUTDOWN_CHILD") == "1" {
		main()
		return
	}
	pg := testkit.StartPostgres(t)
	ctx := t.Context()
	if err := store.MigrateUp(ctx, pg.OwnerDSN); err != nil {
		t.Fatal(err)
	}
	owner, err := pgx.Connect(ctx, pg.OwnerDSN)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = owner.Close(context.Background()) }()
	for _, mode := range []struct {
		name    string
		timeout time.Duration
		release bool
	}{
		{"complete within grace", 5 * time.Second, true},
		{"force close stalled write", time.Second, false},
	} {
		t.Run(mode.name, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(t.Context(), 12*time.Second)
			defer cancel()
			tenant, user, job, session, receipt := uuid.New(), uuid.New(), uuid.Must(uuid.NewV7()), uuid.New(), uuid.Must(uuid.NewV7())
			secret := bytes.Repeat([]byte("d"), 32)
			credentials, err := auth.NewCredentials(secret)
			if err != nil {
				t.Fatal(err)
			}
			token, err := credentials.NewToken()
			if err != nil {
				t.Fatal(err)
			}
			hash, err := auth.TokenHash(token)
			if err != nil {
				t.Fatal(err)
			}
			batch := &pgx.Batch{}
			batch.Queue("INSERT INTO tenants(id,name) VALUES ($1,'Shutdown fixture')", tenant)
			batch.Queue("INSERT INTO users(id,tenant_id,name,email,role) VALUES ($1,$2,'Synthetic tech',$3,'tech')", user, tenant, user.String()+"@example.test")
			batch.Queue(`INSERT INTO auth_sessions(tenant_id,user_id,token_hash,kind,expires_at,absolute_expires_at)
				VALUES ($1,$2,$3,'bearer',now()+interval '1 hour',now()+interval '2 hours')`, tenant, user, hash[:])
			batch.Queue("INSERT INTO jobs(id,tenant_id,assigned_to,created_by,reported_fault) VALUES ($1,$2,$3,$3,'Original observation')", job, tenant, user)
			batch.Queue("INSERT INTO sessions(id,tenant_id,job_id,started_by) VALUES ($1,$2,$3,$4)", session, tenant, job, user)
			if err := owner.SendBatch(ctx, batch).Close(); err != nil {
				t.Fatal(err)
			}

			base, signal, finished := startShutdownServer(t, pg.AppDSN, secret, mode.timeout)
			client := &http.Client{Transport: &http.Transport{}}
			defer client.CloseIdleConnections()
			request := func(method, path, body string) *http.Request {
				t.Helper()
				req, err := http.NewRequestWithContext(ctx, method, base+path, strings.NewReader(body))
				if err != nil {
					t.Fatal(err)
				}
				req.Header.Set("Authorization", "Bearer "+token)
				return req
			}
			open, err := client.Do(request(http.MethodGet, "/v1/sessions/"+session.String()+"/stream", ""))
			if err != nil {
				t.Fatal("open diagnostic stream", err)
			}
			defer func() { _ = open.Body.Close() }()
			if open.StatusCode != http.StatusOK || open.Header.Get("Content-Type") != "text/event-stream" {
				t.Fatalf("stream status=%d content-type=%q", open.StatusCode, open.Header.Get("Content-Type"))
			}
			closedStream := make(chan error, 1)
			go func() {
				_, err := io.Copy(io.Discard, open.Body)
				closedStream <- err
			}()

			hold, err := owner.Begin(ctx)
			if err != nil {
				t.Fatal(err)
			}
			defer func() { _ = hold.Rollback(context.Background()) }()
			if _, err := hold.Exec(ctx, "SELECT 1 FROM jobs WHERE id=$1 FOR UPDATE", job); err != nil {
				t.Fatal(err)
			}
			if _, err := hold.Exec(ctx, "LOCK TABLE sessions IN ACCESS EXCLUSIVE MODE"); err != nil {
				t.Fatal(err)
			}
			patch := request(http.MethodPatch, "/v1/jobs/"+job.String(), `{"reported_fault":"Durable observation"}`)
			patch.Header.Set("Content-Type", "application/json")
			patch.Header.Set("If-Match", `"1"`)
			patch.Header.Set("Idempotency-Key", receipt.String())
			type response struct {
				status int
				body   string
				err    error
			}
			send := func(req *http.Request) <-chan response {
				out := make(chan response, 1)
				go func() {
					res, err := client.Do(req)
					if err != nil {
						out <- response{err: err}
						return
					}
					defer func() { _ = res.Body.Close() }()
					body, err := io.ReadAll(res.Body)
					out <- response{status: res.StatusCode, body: string(body), err: err}
				}()
				return out
			}
			result := send(patch)
			pendingStream := send(request(http.MethodGet, "/v1/sessions/"+session.String()+"/stream", ""))
			deadline, stop := context.WithTimeout(ctx, 3*time.Second)
			defer stop()
			for {
				var waiting int
				err := hold.QueryRow(deadline, `SELECT count(DISTINCT pid)
					FROM pg_locks WHERE NOT granted AND pg_backend_pid()=ANY(pg_blocking_pids(pid))`).Scan(&waiting)
				if err != nil {
					t.Fatal("mutation and stream did not reach PostgreSQL locks", err)
				}
				if waiting == 2 {
					break
				}
				select {
				case got := <-result:
					t.Fatalf("mutation returned before reaching the locked job: %+v", got)
				case got := <-pendingStream:
					t.Fatalf("stream returned before reaching the locked session table: %+v", got)
				case <-time.After(10 * time.Millisecond):
				}
			}

			start := time.Now()
			if err := signal(); err != nil {
				t.Fatal(err)
			}
			waitForShutdownListener(t, strings.TrimPrefix(base, "http://"))
			select {
			case err := <-closedStream:
				if err != nil {
					t.Fatalf("diagnostic stream did not close cleanly: %v", err)
				}
			case <-time.After(700 * time.Millisecond):
				t.Fatal("diagnostic stream held the drain open")
			}
			select {
			case got := <-pendingStream:
				if got.status == http.StatusOK {
					t.Fatalf("blocked diagnostic stream started after shutdown: %+v", got)
				}
			case <-time.After(700 * time.Millisecond):
				t.Fatal("diagnostic stream waiting on PostgreSQL held the drain open")
			}
			// Keep the row locked after the listener and streams close. A request
			// tied to the signal context returns before PostgreSQL can proceed.
			select {
			case got := <-result:
				t.Fatalf("SIGTERM cancelled the admitted mutation before its grace elapsed: %+v", got)
			case <-time.After(120 * time.Millisecond):
			}

			wantVersion, wantReceipts := 1, 0
			if mode.release {
				if err := hold.Commit(ctx); err != nil {
					t.Fatal(err)
				}
				wantVersion, wantReceipts = 2, 1
			}
			select {
			case got := <-result:
				if mode.release && (got.err != nil || got.status != http.StatusOK || !strings.Contains(got.body, "Durable observation")) {
					t.Fatalf("drained mutation: %+v", got)
				}
				if !mode.release && got.err == nil {
					t.Fatalf("stalled mutation received a response after timeout: %+v", got)
				}
			case <-time.After(3 * time.Second):
				t.Fatal("mutation outlived the shutdown bound")
			}
			select {
			case err := <-finished:
				if mode.release && err != nil || !mode.release && err == nil {
					t.Fatalf("server exit after SIGTERM: %v", err)
				}
				elapsed := time.Since(start)
				if !mode.release && (elapsed < 800*time.Millisecond || elapsed > 3*time.Second) {
					t.Fatalf("forced shutdown took %v", elapsed)
				}
				t.Logf("process exited %v after SIGTERM with grace %v", elapsed.Round(time.Millisecond), mode.timeout)
			case <-time.After(2 * time.Second):
				t.Fatal("server process stayed alive after shutdown")
			}
			if !mode.release {
				if err := hold.Rollback(ctx); err != nil {
					t.Fatal(err)
				}
			}

			var version, receipts int
			err = owner.QueryRow(ctx, `SELECT version,(SELECT count(*) FROM idempotency_keys
				WHERE tenant_id=$2 AND key=$3 AND status_code=200) FROM jobs WHERE id=$1`, job, tenant, receipt).Scan(&version, &receipts)
			if err != nil || version != wantVersion || receipts != wantReceipts {
				t.Fatalf("job version=%d durable receipts=%d, want %d,%d (%v)", version, receipts, wantVersion, wantReceipts, err)
			}
		})
	}
}

func waitForShutdownListener(t *testing.T, addr string) {
	t.Helper()
	deadline := time.Now().Add(700 * time.Millisecond)
	for time.Now().Before(deadline) {
		conn, err := net.DialTimeout("tcp4", addr, 100*time.Millisecond)
		if errors.Is(err, syscall.ECONNREFUSED) {
			return
		}
		if conn != nil {
			_ = conn.Close()
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("listener still accepts new connections")
}

func startShutdownServer(t *testing.T, runtimeDSN string, secret []byte, timeout time.Duration) (string, func() error, <-chan error) {
	t.Helper()
	ephemeral := func() string {
		t.Helper()
		listener, err := net.Listen("tcp4", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		addr := listener.Addr().String()
		if err := listener.Close(); err != nil {
			t.Fatal(err)
		}
		return addr
	}
	addr, metrics := ephemeral(), ephemeral()
	bin, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	base := "http://" + addr
	// #nosec G204 -- run the release main in this test binary on loopback.
	cmd := exec.CommandContext(t.Context(), bin, "-test.run=^TestServerSIGTERMDrainsTechnicianMutation$")
	cmd.Env = []string{"DUCTDELTA_TEST_SHUTDOWN_CHILD=1", "DATABASE_URL=" + runtimeDSN, "HTTP_ADDR=" + addr,
		"BASE_URL=" + base, "METRICS_ADDR=" + metrics, "AUTH_CODE_SECRET=" + hex.EncodeToString(secret), "DB_MIN_CONNS=0", "SHUTDOWN_TIMEOUT=" + timeout.String()}
	var logs bytes.Buffer
	cmd.Stdout, cmd.Stderr = &logs, &logs
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	finished := make(chan error, 1)
	done := make(chan struct{})
	go func() {
		finished <- cmd.Wait()
		close(done)
	}()
	t.Cleanup(func() {
		_ = cmd.Process.Kill()
		<-done
		if t.Failed() {
			t.Logf("release server logs:\n%s", logs.String())
		}
	})
	client := &http.Client{Timeout: time.Second, Transport: &http.Transport{}}
	defer client.CloseIdleConnections()
	for deadline := time.Now().Add(5 * time.Second); time.Now().Before(deadline); {
		res, err := client.Get(base + "/readyz")
		if err == nil {
			_ = res.Body.Close()
			if res.StatusCode == http.StatusOK {
				return base, func() error { return cmd.Process.Signal(syscall.SIGTERM) }, finished
			}
		}
		time.Sleep(20 * time.Millisecond)
	}
	t.Fatalf("release listener at %s did not become ready", base)
	return "", nil, nil
}
