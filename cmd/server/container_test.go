//go:build smoke

package main

import (
	"context"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/nyashahama/ductdelta-app/internal/testkit"
)

// TestReleaseImage checks the packaged executables in isolated network namespaces.
// Each can reach only the socket of a fresh synthetic PostgreSQL cluster.
func TestReleaseImage(t *testing.T) {
	image := os.Getenv("DUCTDELTA_TEST_IMAGE")
	if image == "" {
		t.Skip("set DUCTDELTA_TEST_IMAGE to the release image built from this checkout")
	}
	pg := testkit.StartPostgres(t)
	ctx, cancel := context.WithTimeout(t.Context(), 2*time.Minute)
	defer cancel()
	run := func(program string, args ...string) string {
		t.Helper()
		// #nosec G204 -- fixed local docker and setfacl commands on this disposable socket.
		out, err := exec.CommandContext(ctx, program, args...).CombinedOutput()
		if err != nil {
			t.Fatalf("%s: %s (%v)", program, out, err)
		}
		return strings.TrimSpace(string(out))
	}
	dsn, err := url.Parse(pg.AppDSN)
	if err != nil {
		t.Fatal(err)
	}
	rawSocket := filepath.Join(dsn.Query().Get("host"), ".s.PGSQL.5432")
	run("setfacl", "-m", "u:10001:rw", rawSocket)
	const socket = "/run/ductdelta/.s.PGSQL.5432"
	options := []string{"run", "--rm", "--read-only", "--cap-drop=ALL", "--security-opt=no-new-privileges", "--network=none", "--tmpfs", "/tmp:rw,noexec,nosuid", "--mount", "type=bind,src=" + rawSocket + ",dst=" + socket + ",readonly"}
	owner := "DATABASE_OWNER_URL=postgres:///ductdelta?host=/run/ductdelta&user=ductdelta_owner"
	docker := func(args ...string) string {
		t.Helper()
		return run("docker", append(append([]string{}, options...), args...)...)
	}
	docker("-e", owner, image, "ductdelta-admin", "migrate", "up")
	docker("-e", owner, image, "ductdelta-admin", "seed-catalogue")
	docker("-e", owner, image, "ductdelta-admin", "provision-tenant", "--name=Release smoke", "--admin-name=Synthetic admin", "--admin-email=release@example.test", "--tz=UTC", "--units=metric")
	if got := docker(image, "id", "-u"); got != "10001" {
		t.Fatalf("image UID %q", got)
	}
	launch := func(command string) string {
		t.Helper()
		id := docker("-d", "-e", "DATABASE_URL=postgres:///ductdelta?host=/run/ductdelta&user=ductdelta_app", "-e", "BASE_URL=http://localhost:8080", "-e", "AUTH_CODE_SECRET="+strings.Repeat("55", 32), "-e", "EMAIL_PROVIDER=log", image, command)
		t.Cleanup(func() {
			c, stop := context.WithTimeout(context.Background(), 12*time.Second)
			defer stop()
			// #nosec G204 -- id was returned by the local Docker daemon.
			_ = exec.CommandContext(c, "docker", "stop", "-t", "5", id).Run()
		})
		return id
	}
	server, worker := launch("ductdelta-server"), launch("ductdelta-worker")
	get := func(path string) string {
		t.Helper()
		// Execute the HTTP request inside the isolated network namespace.
		return run("docker", "exec", server, "bash", "-ec", `for i in {1..60}; do if { exec 3<>/dev/tcp/127.0.0.1/8080; } 2>/dev/null; then printf 'GET %s HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n' "$1" >&3; cat <&3; exit; fi; sleep .1; done; exit 1`, "backend-probe", path)
	}
	for _, path := range []string{"/readyz", "/healthz", "/app/sign-in"} {
		if response := get(path); !strings.HasPrefix(response, "HTTP/1.1 200") {
			t.Fatalf("%s: %s", path, response)
		}
	}
	db, err := pgx.Connect(ctx, pg.OwnerDSN)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = db.Close(context.Background()) }()
	var count int
	for finish := time.Now().Add(10 * time.Second); time.Now().Before(finish); {
		err = db.QueryRow(ctx, "SELECT count(*) FROM river.river_job WHERE kind='send_email' AND state='completed'").Scan(&count)
		if err != nil {
			t.Fatal(err)
		}
		if count > 0 {
			break
		}
		time.Sleep(100 * time.Millisecond)
	}
	if count != 1 {
		t.Fatal("worker did not complete the queued invitation", run("docker", "logs", worker))
	}
	t.Logf("image=%s uid=10001 read_only=true network=none migrated=pass catalogue=pass ready=200 health=200 sign_in=200 river_invites=%d", image, count)
}
