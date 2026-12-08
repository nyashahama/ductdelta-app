//go:build smoke

package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"io"
	"net/http"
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

const imageOwnerURL = "DATABASE_OWNER_URL=postgres:///ductdelta?host=/run/ductdelta&user=ductdelta_owner"

// imageHarness runs only local images, each with a private network namespace
// and access to one socket of a disposable PostgreSQL cluster.
type imageHarness struct {
	t       *testing.T
	ctx     context.Context
	db      *pgx.Conn
	options []string
	secret  [32]byte
	token   string
}

func startImageHarness(t *testing.T) *imageHarness {
	t.Helper()
	pg := testkit.StartPostgres(t)
	ctx, cancel := context.WithTimeout(t.Context(), 2*time.Minute)
	t.Cleanup(cancel)
	db, err := pgx.Connect(ctx, pg.OwnerDSN)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close(context.Background()) })
	u, err := url.Parse(pg.AppDSN)
	if err != nil {
		t.Fatal(err)
	}
	socket := filepath.Join(u.Query().Get("host"), ".s.PGSQL.5432")
	if out, err := exec.CommandContext(ctx, "setfacl", "-m", "u:10001:rw", socket).CombinedOutput(); err != nil { // #nosec G204 -- harness-owned socket.
		t.Fatalf("grant release UID access to test socket: %s (%v)", out, err)
	}
	h := &imageHarness{t: t, ctx: ctx, db: db, options: []string{
		"run", "--pull=never", "--rm", "--read-only", "--cap-drop=ALL", "--security-opt=no-new-privileges",
		"--network=none", "--tmpfs", "/tmp:rw,noexec,nosuid", "--mount", "type=bind,src=" + socket + ",dst=/run/ductdelta/.s.PGSQL.5432,readonly",
	}}
	if _, err := rand.Read(h.secret[:]); err != nil {
		t.Fatal(err)
	}
	return h
}

func (h *imageHarness) command(args ...string) *exec.Cmd {
	// #nosec G204 -- known local Docker commands, private socket and explicit image IDs.
	return exec.CommandContext(h.ctx, "docker", append(append([]string{}, h.options...), args...)...)
}

func (h *imageHarness) run(args ...string) string {
	h.t.Helper()
	out, err := h.command(args...).CombinedOutput()
	if err != nil {
		h.t.Fatalf("run packaged command: %v\n%s", err, out)
	}
	return strings.TrimSpace(string(out))
}

func (h *imageHarness) launch(image, command string) (string, func()) {
	h.t.Helper()
	memory := "512m"
	if command == "ductdelta-worker" {
		memory = "1g"
	}
	id := h.run("-d", "--cpus", "1", "--memory", memory, "--memory-swap", memory,
		"-e", "DATABASE_URL=postgres:///ductdelta?host=/run/ductdelta&user=ductdelta_app", "-e", "BASE_URL=http://localhost:8080",
		"-e", "AUTH_CODE_SECRET="+hex.EncodeToString(h.secret[:]), "-e", "LOG_LEVEL=warn", "-e", "EMAIL_PROVIDER=log", image, command)
	stopped := false
	stop := func() {
		h.t.Helper()
		if stopped {
			return
		}
		stopped = true
		ctx, cancel := context.WithTimeout(context.Background(), 12*time.Second)
		defer cancel()
		if out, err := exec.CommandContext(ctx, "docker", "stop", "-t", "5", id).CombinedOutput(); err != nil { // #nosec G204 -- id came from docker run.
			h.t.Errorf("stop packaged %s: %s (%v)", command, out, err)
		}
	}
	h.t.Cleanup(stop)
	return id, stop
}

// The HTTP request crosses the release server's real listener inside its
// isolated namespace. Keep sign-in codes and bearer tokens on the pipe.
func (h *imageHarness) request(server, method, path, body string, want int, headers http.Header) []byte {
	h.t.Helper()
	req, err := http.NewRequestWithContext(h.ctx, method, "http://localhost:8080"+path, strings.NewReader(body))
	if err != nil {
		h.t.Fatal(err)
	}
	req.Close = true
	for key, values := range headers {
		req.Header[key] = values
	}
	if body != "" {
		req.Header.Set("Content-Type", "application/json")
	}
	if h.token != "" {
		req.Header.Set("Authorization", "Bearer "+h.token)
	}
	var wire bytes.Buffer
	if err := req.Write(&wire); err != nil {
		h.t.Fatal(err)
	}
	const probe = `for i in {1..60}; do
  if { exec 3<>/dev/tcp/127.0.0.1/8080; } 2>/dev/null; then
    cat >&3 && cat <&3; exit $?
  fi
  sleep .1
done
exit 1`
	cmd := exec.CommandContext(h.ctx, "docker", "exec", "-i", server, "bash", "-ec", probe) // #nosec G204 -- id came from docker run.
	cmd.Stdin = &wire
	out, err := cmd.Output()
	if err != nil {
		h.t.Fatalf("%s %s probe: %v", method, path, err)
	}
	reply, err := http.ReadResponse(bufio.NewReader(bytes.NewReader(out)), req)
	if err != nil {
		h.t.Fatal(err)
	}
	defer func() { _ = reply.Body.Close() }()
	if reply.StatusCode != want {
		h.t.Fatalf("%s %s returned %d, want %d", method, path, reply.StatusCode, want)
	}
	data, err := io.ReadAll(reply.Body)
	if err != nil {
		h.t.Fatal(err)
	}
	return data
}

func (h *imageHarness) waitForEmail(after int64, template string) {
	h.t.Helper()
	for finish := time.Now().Add(12 * time.Second); time.Now().Before(finish); {
		var count int
		if err := h.db.QueryRow(h.ctx, `SELECT count(*) FROM river.river_job WHERE kind='send_email'
			AND state='completed' AND id>$1 AND args->>'template'=$2`, after, template).Scan(&count); err != nil {
			h.t.Fatal(err)
		}
		if count == 1 {
			return
		}
		time.Sleep(50 * time.Millisecond)
	}
	h.t.Fatal("release worker did not complete the new email job")
}

func TestReleaseImage(t *testing.T) {
	image := os.Getenv("DUCTDELTA_TEST_IMAGE")
	if image == "" {
		t.Skip("set DUCTDELTA_TEST_IMAGE to the release image built from this checkout")
	}
	h := startImageHarness(t)
	h.run("-e", imageOwnerURL, image, "ductdelta-admin", "migrate", "up")
	h.run("-e", imageOwnerURL, image, "ductdelta-admin", "seed-catalogue")
	h.run("-e", imageOwnerURL, image, "ductdelta-admin", "provision-tenant", "--name=Release smoke", "--admin-name=Synthetic admin", "--admin-email=release@example.test", "--tz=UTC", "--units=metric")
	if got := h.run(image, "id", "-u"); got != "10001" {
		t.Fatalf("image UID %q", got)
	}
	server, _ := h.launch(image, "ductdelta-server")
	h.launch(image, "ductdelta-worker")
	for _, path := range []string{"/readyz", "/healthz", "/app/sign-in"} {
		h.request(server, http.MethodGet, path, "", http.StatusOK, nil)
	}
	h.waitForEmail(0, "user_invite")
	t.Logf("image=%s uid=10001 read_only=true network=none migrated=pass catalogue=pass ready=200 health=200 sign_in=200 river_invites=1", image)
}
