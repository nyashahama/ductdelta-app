package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/nyashahama/ductdelta-app/internal/domain"
)

type queuedJobPatch struct {
	ID         string            `json:"id"`
	ResourceID string            `json:"resource_id"`
	Method     string            `json:"method"`
	Path       string            `json:"path"`
	IfMatch    string            `json:"if_match"`
	Key        string            `json:"idempotency_key,omitempty"`
	Body       map[string]string `json:"body"`
}

const editsPerJob = 10

func queuedOfflineEdits(t *testing.T, first, second string) ([]queuedJobPatch, string) {
	t.Helper()
	var edits []queuedJobPatch
	for _, job := range []string{first, second} {
		for version := 1; version <= editsPerJob; version++ {
			edit := queuedJobPatch{
				ID: uuid.Must(uuid.NewV7()).String(), ResourceID: job,
				Method: http.MethodPatch, Path: "/v1/jobs/" + job, IfMatch: fmt.Sprintf(`"%d"`, version),
				Body: map[string]string{"reported_fault": fmt.Sprintf("Offline observation %d", len(edits)+1)},
			}
			if version%2 == 0 {
				edit.Key = uuid.Must(uuid.NewV7()).String()
			}
			edits = append(edits, edit)
		}
	}
	raw, err := json.Marshal(map[string]any{"mutations": edits})
	if err != nil {
		t.Fatal(err)
	}
	return edits, string(raw)
}

// Hold the second job's row so the real HTTP request is still in flight after
// the first ten writes commit. There is no fault-injection hook in the server.
func killDuringOfflineBatch(t *testing.T, observer *pgx.Conn, base, token, batch, first, second string, kill func()) {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	hold, err := observer.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = hold.Rollback(context.Background()) }()
	var exists int
	if err := hold.QueryRow(ctx, "SELECT 1 FROM jobs WHERE id=$1 FOR UPDATE", second).Scan(&exists); err != nil {
		t.Fatal(err)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, base+"/v1/sync", strings.NewReader(batch))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Content-Type", "application/json")
	finished := make(chan error, 1)
	go func() {
		response, err := http.DefaultClient.Do(req)
		if response != nil {
			_ = response.Body.Close()
		}
		finished <- err
	}()
	for {
		var waiting bool
		err := hold.QueryRow(ctx, `SELECT EXISTS (
			SELECT 1 FROM pg_locks WHERE NOT granted AND pg_backend_pid() = ANY(pg_blocking_pids(pid))
		)`).Scan(&waiting)
		if err != nil {
			t.Fatal("waiting for the second job's update", err)
		}
		if waiting {
			break
		}
		select {
		case err := <-finished:
			t.Fatalf("batch returned before reaching the locked job: %v", err)
		case <-ctx.Done():
			t.Fatal("batch did not reach the locked job", ctx.Err())
		case <-time.After(10 * time.Millisecond):
		}
	}
	checkOfflineState(t, hold.Conn(), first, second, editsPerJob+1, 1, editsPerJob)
	kill()
	select {
	case err := <-finished:
		if err == nil || ctx.Err() != nil {
			t.Fatalf("expected the server kill to interrupt the HTTP response, transport=%v context=%v", err, ctx.Err())
		}
	case <-ctx.Done():
		t.Fatal("client did not observe the server kill", ctx.Err())
	}
}

func checkOfflineState(t *testing.T, conn *pgx.Conn, first, second string, firstVersion, secondVersion, receipts int) {
	t.Helper()
	var gotFirst, gotSecond, gotReceipts, jobs int
	err := conn.QueryRow(t.Context(), `SELECT
		(SELECT version FROM jobs WHERE id=$1), (SELECT version FROM jobs WHERE id=$2),
		(SELECT count(*) FROM idempotency_keys), (SELECT count(*) FROM jobs)`, first, second).
		Scan(&gotFirst, &gotSecond, &gotReceipts, &jobs)
	if err != nil || jobs != 2 || gotFirst != firstVersion || gotSecond != secondVersion || gotReceipts != receipts {
		t.Fatalf("jobs=%d versions=(%d,%d) receipts=%d, want 2 (%d,%d) %d, err=%v",
			jobs, gotFirst, gotSecond, gotReceipts, firstVersion, secondVersion, receipts, err)
	}
}

func checkOfflineResults(t *testing.T, raw []byte, edits []queuedJobPatch) {
	t.Helper()
	var batch struct {
		Results []struct {
			ID      string
			Status  int
			Body    domain.JobRecord
			Problem struct{ Code, Detail string }
		}
	}
	if err := json.Unmarshal(raw, &batch); err != nil || len(batch.Results) != len(edits) {
		t.Fatalf("recovered %d of %d item results, err=%v", len(batch.Results), len(edits), err)
	}
	for i, edit := range edits {
		r := batch.Results[i]
		if r.ID != edit.ID || r.Status != http.StatusOK || r.Body.ID.String() != edit.ResourceID ||
			r.Body.Version != i%editsPerJob+2 || r.Body.ReportedFault == nil || *r.Body.ReportedFault != edit.Body["reported_fault"] {
			t.Fatalf("item %d lost its ordered response: status=%d version=%d problem=%s %s", i+1, r.Status, r.Body.Version, r.Problem.Code, r.Problem.Detail)
		}
	}
}
