package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"strings"
	"testing"

	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/store"
	"github.com/nyashahama/ductdelta-app/internal/testkit"
)

func TestAdminEmailReconciliationNeverRequeues(t *testing.T) {
	ctx := t.Context()
	pg := testkit.StartPostgres(t)
	if err := store.MigrateUp(ctx, pg.OwnerDSN); err != nil {
		t.Fatal(err)
	}
	pool, err := store.OpenPool(ctx, pg.AppDSN, 0, 2)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	ledger := store.NewEmailLedger(pool)
	ref := strings.Repeat("a", 64)
	hash := sha256.Sum256([]byte("synthetic email"))
	claim, err := ledger.Claim(ctx, ref, hash, [32]byte{}, "ses", false)
	if err != nil {
		t.Fatal(err)
	}
	if err := ledger.Finish(ctx, ref, claim.Token, domain.EmailHeld, ""); err != nil {
		t.Fatal(err)
	}
	run := func(args ...string) domain.EmailDeliveryReport {
		t.Helper()
		var out, diag bytes.Buffer
		status := execute(ctx, append([]string{"email-delivery"}, args...), func(key string) string {
			if key == "DATABASE_OWNER_URL" {
				return pg.OwnerDSN
			}
			return ""
		}, &out, &diag)
		if status != 0 {
			t.Fatalf("email-delivery %v = %d, %s", args, status, diag.String())
		}
		var report domain.EmailDeliveryReport
		if err := json.Unmarshal(out.Bytes(), &report); err != nil {
			t.Fatal(err)
		}
		return report
	}
	if result := run("show", "--ref", ref); result.State != domain.EmailHeld {
		t.Fatalf("report %+v", result)
	}
	report := run("reconcile", "--ref", ref, "--provider", "ses", "--message-id", "synthetic-receipt")
	if report.State != domain.EmailAccepted || report.ReconciledAt == nil {
		t.Fatalf("reconcile %+v", report)
	}
	again, err := ledger.Claim(ctx, ref, hash, [32]byte{}, "postmark", true)
	if err != nil || again.State != domain.EmailAccepted {
		t.Fatalf("reconciled send reclaimed %+v, %v", again, err)
	}
	var queued int
	if err := pool.QueryRow(ctx, "SELECT count(*) FROM river.river_job WHERE kind='send_email'").Scan(&queued); err != nil || queued != 0 {
		t.Fatalf("operator reconciliation queued a send: %d, %v", queued, err)
	}
}
