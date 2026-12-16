package store_test

import (
	"errors"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/store"
)

func TestReopenClassification(t *testing.T) {
	ctx := t.Context()
	f := openFieldTest(t)
	for _, kind := range []domain.ReopenKind{"paperwork", "planned", "unexpected", "same_fault", ""} {
		t.Run(string(kind), func(t *testing.T) {
			id := createFixJob(t, f)
			fixID, _ := domain.ParseFixRecordID(uuidText(t, ctx, f.owner))
			fix, _, err := f.app.CloseFix(ctx, f.tech, domain.FixClose{JobID: id, Fix: domain.FixInput{ID: fixID, RootCause: "Cable loose", Action: "Secured cable"}}, "close")
			if err != nil {
				t.Fatal(err)
			}
			job, err := f.app.Job(ctx, f.tech, id)
			if err != nil {
				t.Fatal(err)
			}
			key, _ := domain.ParseIdempotencyKey(uuidText(t, ctx, f.owner))
			input := domain.JobAction{ID: id, Version: job.Version, Key: key, ReopenKind: "paperwork?"}
			const reason = "Office checked ticket"
			if _, err = f.app.ReopenJob(ctx, f.lead, input, reason, "invalid"); !errors.Is(err, domain.ErrValidation) {
				t.Fatalf("accepted invalid classification: %v", err)
			}
			input.ReopenKind = kind
			if _, err = f.app.ReopenJob(ctx, f.other, input, reason, "other"); err == nil {
				t.Fatal("cross-tenant reopening")
			}
			for range 2 {
				if _, err = f.app.ReopenJob(ctx, f.lead, input, reason, "retry"); err != nil {
					t.Fatal(err)
				}
			}
			input.ReopenKind = "planned"
			if kind == "planned" {
				input.ReopenKind = "unexpected"
			}
			if _, err = f.app.ReopenJob(ctx, f.lead, input, reason, "changed"); !errors.Is(err, domain.ErrIdempotencyMismatch) {
				t.Fatalf("changed replay: %v", err)
			}
			want := kind
			if want == "" {
				want = "unknown"
			}
			var n int
			err = f.owner.QueryRow(ctx, `SELECT count(*) FROM job_reopenings WHERE job_id=$1 AND closed_version=$2 AND kind=$3
                AND actor_id=$4 AND reason=$5 AND fix_record_id=$6 AND asset_id=$7`, id.String(), job.Version, want, f.lead.UserID.String(), reason, fix.ID.String(), fix.AssetID.String()).Scan(&n)
			if err != nil || n != 1 {
				t.Fatalf("expected one linked event, got %d, %v", n, err)
			}
			err = store.WithTenantTx(ctx, f.pool, f.other.TenantID.String(), func(tx pgx.Tx) error {
				return tx.QueryRow(ctx, "SELECT count(*) FROM job_reopenings").Scan(&n)
			})
			if err != nil || n != 0 {
				t.Fatalf("other tenant can see %d entries, %v", n, err)
			}
			got, err := f.app.Fix(ctx, f.tech, fix.ID)
			if err != nil || (got.Outcome == domain.OutcomeCallback) != (kind == "same_fault") || got.ReviewedAt != nil {
				t.Fatalf("wrong callback or review: %+v, %v", got, err)
			}
		})
	}
}
