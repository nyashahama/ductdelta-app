//go:build smoke

package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
)

func (h *imageHarness) localImage(ref string) string {
	h.t.Helper()
	out, err := exec.CommandContext(h.ctx, "docker", "image", "inspect", "--format", "{{.Id}}", ref).Output() // #nosec G204 -- explicit local release image.
	if err != nil {
		h.t.Fatalf("resolve locally built image %q: %v", ref, err)
	}
	return strings.TrimSpace(string(out))
}

func (h *imageHarness) scalar(query string, args ...any) int64 {
	h.t.Helper()
	var v int64
	if err := h.db.QueryRow(h.ctx, query, args...).Scan(&v); err != nil {
		h.t.Fatal(err)
	}
	return v
}

func (h *imageHarness) pendingHead(candidate string) int64 {
	h.t.Helper()
	status := h.run("-e", imageOwnerURL, candidate, "ductdelta-admin", "migrate", "status")
	var head int64
	var found bool
	for _, line := range strings.Split(status, "\n") {
		cols := strings.Fields(line)
		if len(cols) != 3 || cols[0] != "app" {
			continue
		}
		found = true
		v, err := strconv.ParseInt(cols[1], 10, 64)
		if err != nil {
			h.t.Fatal(err)
		}
		switch cols[2] {
		case "pending":
			head = max(head, v)
		case "applied":
		default:
			h.t.Fatalf("unknown application migration state %q", cols[2])
		}
	}
	if !found {
		h.t.Fatal("candidate migration status returned no application versions")
	}
	return head
}

// Pause the last pending Goose transaction at its real history insert. Earlier
// migrations have committed and the previous server is still taking traffic.
func (h *imageHarness) checkMidUpgrade(candidate, oldServer, newServer string, pending int64) {
	h.t.Helper()
	_, err := h.db.Exec(h.ctx, fmt.Sprintf(`
CREATE FUNCTION rollout_drill_wait() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(442275);
  RETURN NEW;
END;
$$;
CREATE TRIGGER rollout_drill_wait AFTER INSERT ON public.goose_db_version
  FOR EACH ROW WHEN (NEW.is_applied AND NEW.version_id=%d) EXECUTE FUNCTION rollout_drill_wait();
SELECT pg_advisory_lock(442275)`, pending)) // #nosec G201 -- pending is a parsed integer from the candidate image.
	if err != nil {
		h.t.Fatal(err)
	}
	cmd := h.command("-e", imageOwnerURL, candidate, "ductdelta-admin", "migrate", "up")
	var output bytes.Buffer
	cmd.Stdout, cmd.Stderr = &output, &output
	done := make(chan struct{})
	var migrationErr error
	go func() {
		migrationErr = cmd.Run()
		close(done)
	}()
	// Always release the test barrier and reap the migration container, even
	// when a live readiness or authorization assertion fails.
	defer func() {
		cleanup, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if _, err := h.db.Exec(cleanup, "SELECT pg_advisory_unlock(442275)"); err != nil {
			h.t.Error(err)
		}
		<-done
		if migrationErr != nil {
			h.t.Errorf("candidate migration: %v\n%s", migrationErr, &output)
		}
	}()
	for finish := time.Now().Add(20 * time.Second); ; {
		locked := h.scalar(`SELECT count(*) FROM pg_stat_activity p WHERE p.wait_event='advisory'
			AND pg_backend_pid()=ANY(pg_blocking_pids(p.pid))`)
		if locked == 1 {
			break
		}
		if time.Now().After(finish) {
			h.t.Fatal("candidate did not reach the final pending migration")
		}
		select {
		case <-done:
			h.t.Fatal("candidate exited before reaching the final pending migration")
		case <-time.After(25 * time.Millisecond):
		}
	}
	h.request(oldServer, http.MethodGet, "/readyz", "", 200, nil)
	h.request(oldServer, http.MethodGet, "/v1/me", "", 200, nil)
	h.request(newServer, http.MethodGet, "/readyz", "", 503, nil)
}

func TestReleaseImageRollback(t *testing.T) {
	oldRef, newRef := os.Getenv("DUCTDELTA_PREVIOUS_IMAGE"), os.Getenv("DUCTDELTA_TEST_IMAGE")
	if oldRef == "" || newRef == "" {
		t.Skip("set DUCTDELTA_PREVIOUS_IMAGE and DUCTDELTA_TEST_IMAGE to two local release images")
	}
	h := startImageHarness(t)
	previous, candidate := h.localImage(oldRef), h.localImage(newRef)
	if previous == candidate {
		t.Fatal("the rollback drill requires two different release images")
	}

	h.run("-e", imageOwnerURL, previous, "ductdelta-admin", "migrate", "up")
	const readHead = "SELECT release_head FROM public.schema_compatibility WHERE singleton"
	priorHead := h.scalar(readHead)
	const email = "rollback@example.test"
	h.run("-e", imageOwnerURL, previous, "ductdelta-admin", "provision-tenant", "--name=Rollback drill", "--admin-name=Synthetic admin", "--admin-email="+email)
	oldServer, stopOldServer := h.launch(previous, "ductdelta-server")
	h.request(oldServer, http.MethodGet, "/readyz", "", 200, nil)
	h.request(oldServer, http.MethodPost, "/v1/auth/email/start", `{"email":"rollback@example.test"}`, 202, nil)
	var sealed string
	if err := h.db.QueryRow(h.ctx, `SELECT args->'vars'->>'SealedCode' FROM river.river_job
		WHERE kind='send_email' AND args->>'template'='sign_in_code' AND args->>'to'=$1`, email).Scan(&sealed); err != nil {
		t.Fatal(err)
	}
	code, err := auth.OpenCode(h.secret[:], sealed)
	if err != nil {
		t.Fatal(err)
	}
	var login struct{ Token string }
	reply := h.request(oldServer, http.MethodPost, "/v1/auth/email/verify", fmt.Sprintf(`{"email":%q,"code":%q,"client":"mobile"}`, email, code), 200, nil)
	if err := json.Unmarshal(reply, &login); err != nil || login.Token == "" {
		t.Fatal("previous image sign-in did not issue a bearer session")
	}
	h.token = login.Token
	_, stopOldWorker := h.launch(previous, "ductdelta-worker")
	h.waitForEmail(0, "sign_in_code")
	job := uuid.Must(uuid.NewV7()).String()
	path := "/v1/jobs/" + job
	h.request(oldServer, http.MethodPost, "/v1/jobs", fmt.Sprintf(`{"id":%q,"reported_fault":"Initial field observation"}`, job), 201, nil)

	pending := h.pendingHead(candidate)
	newServer, stopNewServer := h.launch(candidate, "ductdelta-server")
	if pending > 0 {
		h.request(newServer, http.MethodGet, "/readyz", "", 503, nil)
		h.checkMidUpgrade(candidate, oldServer, newServer, pending)
	} else {
		h.run("-e", imageOwnerURL, candidate, "ductdelta-admin", "migrate", "up")
	}
	h.request(oldServer, http.MethodGet, "/readyz", "", 200, nil)
	h.request(newServer, http.MethodGet, "/readyz", "", 200, nil)
	head := h.scalar(readHead)
	if pending > 0 && head != max(priorHead, pending) {
		t.Fatalf("candidate recorded migration head %d, expected %d", head, max(priorHead, pending))
	}
	_, stopNewWorker := h.launch(candidate, "ductdelta-worker")
	stopOldWorker()
	stopOldServer()

	patch := func(server, key, observation string, version int) {
		t.Helper()
		headers := http.Header{"If-Match": {fmt.Sprintf(`"%d"`, version)}, "Idempotency-Key": {key}}
		reply := h.request(server, http.MethodPatch, path, fmt.Sprintf(`{"reported_fault":%q}`, observation), 200, headers)
		var saved domain.JobRecord
		if err := json.Unmarshal(reply, &saved); err != nil || saved.ID.String() != job || saved.Version != version+1 || saved.ReportedFault == nil || *saved.ReportedFault != observation {
			t.Fatalf("unexpected saved job at version %d: %v", version, err)
		}
	}
	firstKey, secondKey := uuid.Must(uuid.NewV7()).String(), uuid.Must(uuid.NewV7()).String()
	patch(newServer, firstKey, "Observation saved on new release", 1)
	const maxJobID = "SELECT coalesce(max(id),0) FROM river.river_job"
	checkpoint := h.scalar(maxJobID)
	h.run("-e", imageOwnerURL, candidate, "ductdelta-admin", "provision-tenant", "--name=Rollback queue", "--admin-name=Synthetic peer", "--admin-email=rollback-queue@example.test")
	h.waitForEmail(checkpoint, "user_invite")

	rolledBack, _ := h.launch(previous, "ductdelta-server")
	h.request(rolledBack, http.MethodGet, "/readyz", "", 200, nil)
	h.launch(previous, "ductdelta-worker")
	stopNewWorker()
	stopNewServer()
	h.request(rolledBack, http.MethodGet, "/v1/me", "", 200, nil)
	patch(rolledBack, firstKey, "Observation saved on new release", 1)
	patch(rolledBack, secondKey, "Observation saved after rollback", 2)
	receipts := h.scalar("SELECT count(*) FROM idempotency_keys WHERE key IN ($1,$2)", firstKey, secondKey)
	if receipts != 2 || h.scalar("SELECT version FROM jobs WHERE id=$1", job) != 3 {
		t.Fatal("rollback failed to preserve both job edits and their receipts")
	}
	checkpoint = h.scalar(maxJobID)
	h.request(rolledBack, http.MethodPost, "/v1/auth/email/start", `{"email":"rollback-queue@example.test"}`, 202, nil)
	h.waitForEmail(checkpoint, "sign_in_code")
	if head > priorHead {
		out, err := h.command("-e", imageOwnerURL, previous, "ductdelta-admin", "migrate", "up").CombinedOutput()
		if err == nil || !strings.Contains(string(out), "unexpected application migration version") {
			t.Fatal("previous migrator did not reject the upgraded database")
		}
	}
	if h.scalar(readHead) != head {
		t.Fatal("schema head changed on application rollback")
	}
	t.Logf("previous=%s candidate=%s schema_head=%d->%d after_rollback=%d signed_in_session=retained job_version=3 receipts=2 both_workers=pass", previous, candidate, priorHead, head, head)
}
