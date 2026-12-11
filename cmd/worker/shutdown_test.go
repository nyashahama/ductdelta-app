package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net"
	"os"
	"os/exec"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/providers/email"
	"github.com/nyashahama/ductdelta-app/internal/store"
	"github.com/nyashahama/ductdelta-app/internal/testkit"
	"github.com/riverqueue/river"
)

func TestWorkerSIGTERMFinishesOrReleasesAdmittedJob(t *testing.T) {
	if os.Getenv("DUCTDELTA_TEST_WORKER_SHUTDOWN_CHILD") == "1" {
		main()
		return
	}

	runtimeDSN, owner, queue := workerTestQueue(t)

	for _, tc := range []struct {
		name      string
		grace     time.Duration
		interrupt bool
	}{
		{name: "finish within grace", grace: 5 * time.Second},
		{name: "replace after cancellation", grace: time.Second, interrupt: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
			defer cancel()
			messageID := uuid.Must(uuid.NewV7()).String()
			recipient := "rollout-" + messageID + "@example.test"
			message := domain.EmailMessage{IdempotencyKey: "worker-rollout/" + messageID, Template: "export_ready",
				To: recipient, Vars: map[string]string{"ExportID": messageID}}
			inserted, err := queue.Insert(ctx, message, &river.InsertOpts{Queue: "urgent", MaxAttempts: 5})
			if err != nil {
				t.Fatal(err)
			}
			jobID := inserted.Job.ID
			reference := email.DeliveryReference(message.IdempotencyKey)

			hold, err := owner.Begin(ctx)
			if err != nil {
				t.Fatal(err)
			}
			defer func() { _ = hold.Rollback(context.Background()) }()
			// The real email worker must obtain a durable claim before calling
			// its sender. Holding this table lets River admit the job first.
			if _, err := hold.Exec(ctx, "LOCK TABLE email_deliveries IN ACCESS EXCLUSIVE MODE"); err != nil {
				t.Fatal(err)
			}
			first := startRolloutWorker(t, runtimeDSN, tc.grace, "")
			awaitWorkerState(t, ctx, "River admitted the locked job", func() (bool, error) {
				var reached bool
				err := hold.QueryRow(ctx, `SELECT EXISTS(SELECT FROM river.river_job WHERE id=$1 AND state='running')
					AND EXISTS(SELECT FROM pg_locks WHERE NOT granted AND relation='email_deliveries'::regclass
						AND pg_backend_pid()=ANY(pg_blocking_pids(pid)))`, jobID).Scan(&reached)
				return reached, err
			})
			started := time.Now()
			if err := first.cmd.Process.Signal(syscall.SIGTERM); err != nil {
				t.Fatal(err)
			}
			select {
			case <-first.done:
				t.Fatal("worker exited before giving the admitted job any grace")
			case <-time.After(150 * time.Millisecond):
			}

			assertJob := func(wantState string, wantAttempt, wantDelivery int) {
				t.Helper()
				var state string
				var attempt, delivery, total, matchingJobs int
				var key string
				if err := owner.QueryRow(ctx, `SELECT state::text, attempt, args->>'idempotency_key',
					(SELECT count(*) FROM email_deliveries WHERE reference=$2 AND status='accepted'),
					(SELECT count(*) FROM email_deliveries WHERE reference=$2),
					(SELECT count(*) FROM river.river_job WHERE kind='send_email' AND args->>'idempotency_key'=$3)
					FROM river.river_job WHERE id=$1`, jobID, reference, message.IdempotencyKey).
					Scan(&state, &attempt, &key, &delivery, &total, &matchingJobs); err != nil {
					t.Fatal(err)
				}
				if state != wantState || attempt != wantAttempt || delivery != wantDelivery || total != wantDelivery || key != message.IdempotencyKey || matchingJobs != 1 {
					t.Fatalf("job state=%s attempt=%d accepted=%d ledger rows=%d logical key=%q jobs with key=%d",
						state, attempt, delivery, total, key, matchingJobs)
				}
			}

			if !tc.interrupt {
				if err := hold.Commit(ctx); err != nil {
					t.Fatal(err)
				}
			}
			first.wait(t, ctx)
			elapsed := time.Since(started)
			if tc.interrupt && (elapsed < 800*time.Millisecond || elapsed > 3*time.Second) {
				t.Fatalf("forced cancellation took %v with grace %v", elapsed, tc.grace)
			}
			t.Logf("original worker exited %v after SIGTERM (grace %v)", elapsed.Round(time.Millisecond), tc.grace)
			workers := []*rolloutWorker{first}
			if tc.interrupt {
				if err := hold.Rollback(ctx); err != nil {
					t.Fatal(err)
				}
				assertJob("available", 0, 0)
				t.Log("interrupted job available with no consumed attempt or email ledger row")

				restarted := time.Now()
				replacement := startRolloutWorker(t, runtimeDSN, 5*time.Second, "")
				workers = append(workers, replacement)
				awaitWorkerState(t, ctx, "replacement completed the same River job", func() (bool, error) {
					var completed bool
					err := owner.QueryRow(ctx, "SELECT state='completed' FROM river.river_job WHERE id=$1", jobID).Scan(&completed)
					return completed, err
				})
				t.Logf("replacement completed the available job after %v", time.Since(restarted).Round(time.Millisecond))
				if err := replacement.cmd.Process.Signal(syscall.SIGTERM); err != nil {
					t.Fatal(err)
				}
				replacement.wait(t, ctx)
			}

			assertJob("completed", 1, 1)
			dispatches := 0
			for _, worker := range workers {
				dispatches += worker.dispatches(recipient)
			}
			if dispatches != 1 || tc.interrupt && first.dispatches(recipient) != 0 {
				t.Fatalf("synthetic dispatches=%d first worker dispatches=%d", dispatches, first.dispatches(recipient))
			}
		})
	}
}

// Hold the delivery ledger while River admits a backlog. One extra message must
// stay available until a slot opens, then the worker must finish every message.
func TestWorkerQueueProfile(t *testing.T) {
	runtimeDSN, owner, queue := workerTestQueue(t)

	for _, tc := range []struct {
		name, profile  string
		workers, limit int
	}{
		{"default pilot", "", 1, 10},
		{"design point per instance", "design-point", 1, 20},
		{"design point fleet", "design-point", 2, 40},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(t.Context(), 9*time.Second)
			defer cancel()
			var ids []int64
			for range tc.limit + 1 {
				id := uuid.Must(uuid.NewV7()).String()
				msg := domain.EmailMessage{IdempotencyKey: id, Template: "export_ready", To: "queue@example.test",
					Vars: map[string]string{"ExportID": id}}
				item, err := queue.Insert(ctx, msg, &river.InsertOpts{Queue: "urgent"})
				if err != nil {
					t.Fatal(err)
				}
				ids = append(ids, item.Job.ID)
			}
			hold, err := owner.Begin(ctx)
			if err != nil {
				t.Fatal(err)
			}
			defer func() { _ = hold.Rollback(context.Background()) }()
			if _, err := hold.Exec(ctx, "LOCK TABLE email_deliveries IN ACCESS EXCLUSIVE MODE"); err != nil {
				t.Fatal(err)
			}
			var workers []*rolloutWorker
			for range tc.workers {
				workers = append(workers, startRolloutWorker(t, runtimeDSN, time.Second, tc.profile))
			}
			awaitWorkerState(t, ctx, fmt.Sprintf("%d admitted and one queued", tc.limit), func() (bool, error) {
				var running, available int
				err := hold.QueryRow(ctx, `SELECT count(*) FILTER (WHERE state='running'), count(*) FILTER (WHERE state='available')
					FROM river.river_job WHERE id=ANY($1)`, ids).Scan(&running, &available)
				if running > tc.limit {
					return false, fmt.Errorf("worker admitted %d jobs, limit %d", running, tc.limit)
				}
				return running == tc.limit && available == 1, err
			})
			if err := hold.Commit(ctx); err != nil {
				t.Fatal(err)
			}
			awaitWorkerState(t, ctx, "whole backlog completed once", func() (bool, error) {
				var ok bool
				err := owner.QueryRow(ctx, `SELECT count(*)=$2 AND bool_and(state='completed' AND attempt=1) FROM river.river_job WHERE id=ANY($1)`, ids, len(ids)).Scan(&ok)
				return ok, err
			})
			for _, worker := range workers {
				if err := worker.cmd.Process.Signal(syscall.SIGTERM); err != nil {
					t.Fatal(err)
				}
				worker.wait(t, ctx)
			}
		})
	}
}

func workerTestQueue(t *testing.T) (string, *pgx.Conn, *river.Client[pgx.Tx]) {
	t.Helper()
	pg := testkit.StartPostgres(t)
	if err := store.MigrateUp(t.Context(), pg.OwnerDSN); err != nil {
		t.Fatal(err)
	}
	owner, err := pgx.Connect(t.Context(), pg.OwnerDSN)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = owner.Close(context.Background()) })
	pool, err := store.OpenPool(t.Context(), pg.AppDSN, 0, 3)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	queue, err := store.NewJobClient(pool, &river.Config{})
	if err != nil {
		t.Fatal(err)
	}
	return pg.AppDSN, owner, queue
}

func awaitWorkerState(t *testing.T, ctx context.Context, label string, observed func() (bool, error)) {
	t.Helper()
	for {
		ok, err := observed()
		if err != nil {
			t.Fatalf("waiting for %s: %v", label, err)
		}
		if ok {
			return
		}
		select {
		case <-ctx.Done():
			t.Fatalf("waiting for %s: %v", label, ctx.Err())
		case <-time.After(20 * time.Millisecond):
		}
	}
}

type rolloutWorker struct {
	cmd  *exec.Cmd
	done chan struct{}
	err  error
	logs bytes.Buffer
}

func startRolloutWorker(t *testing.T, runtimeDSN string, grace time.Duration, profile string) *rolloutWorker {
	t.Helper()
	metrics, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	metricsAddr := metrics.Addr().String()
	if err := metrics.Close(); err != nil {
		t.Fatal(err)
	}
	bin, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	// #nosec G204 -- this test binary invokes the release worker main.
	cmd := exec.CommandContext(t.Context(), bin, "-test.run=^TestWorkerSIGTERMFinishesOrReleasesAdmittedJob$")
	cmd.Env = []string{"DUCTDELTA_TEST_WORKER_SHUTDOWN_CHILD=1", "DATABASE_URL=" + runtimeDSN, "DB_MIN_CONNS=0",
		"BASE_URL=http://127.0.0.1:8080", "METRICS_ADDR=" + metricsAddr, "EMAIL_PROVIDER=log", "SHUTDOWN_TIMEOUT=" + grace.String(),
		"AUTH_CODE_SECRET=" + strings.Repeat("53", 32), "WORKER_PROFILE=" + profile}
	worker := &rolloutWorker{cmd: cmd, done: make(chan struct{})}
	cmd.Stdout, cmd.Stderr = &worker.logs, &worker.logs
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	go func() {
		worker.err = cmd.Wait()
		close(worker.done)
	}()
	t.Cleanup(func() {
		_ = cmd.Process.Kill()
		<-worker.done
		if t.Failed() {
			t.Logf("release worker logs:\n%s", worker.logs.String())
		}
	})
	return worker
}

func (w *rolloutWorker) wait(t *testing.T, ctx context.Context) {
	t.Helper()
	select {
	case <-w.done:
		if w.err != nil {
			t.Fatal("release worker exit", w.err)
		}
	case <-ctx.Done():
		t.Fatal("release worker did not exit", ctx.Err())
	}
}

func (w *rolloutWorker) dispatches(recipient string) int {
	count := 0
	for _, line := range bytes.Split(w.logs.Bytes(), []byte{'\n'}) {
		var log struct {
			Message string `json:"msg"`
			To      string `json:"to"`
		}
		err := json.Unmarshal(line, &log)
		if err == nil && log.Message == "local email" && log.To == recipient {
			count++
		}
	}
	return count
}
