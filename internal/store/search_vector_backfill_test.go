package store_test

import (
	"context"
	"testing"
	"time"

	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/store"
	"github.com/nyashahama/ductdelta-app/internal/testkit"
)

func TestSearchVectorBackfillResumesFromCanonicalRows(t *testing.T) {
	ctx := t.Context()
	pg := testkit.StartPostgres(t)
	if err := store.MigrateUp(ctx, pg.OwnerDSN); err != nil {
		t.Fatal(err)
	}
	owner := connectOwner(t, ctx, pg.OwnerDSN)
	a := seedServiceFixture(t, ctx, owner, "Backfill A")
	b := seedServiceFixture(t, ctx, owner, "Backfill B")
	aID, _ := domain.ParseTenantID(a.tenant)
	reference := searchAxis(1, 1)
	// Simulate persisted source rows that predate the maintenance trigger.
	runSQL(t, ctx, owner, `ALTER TABLE public.pages DISABLE TRIGGER maintain_page_search_vector`)
	runSQL(t, ctx, owner, `UPDATE public.pages SET embedding=$3::text::vector WHERE id IN ($1,$2)`, a.page, b.page, reference)
	another := uuidText(t, ctx, owner)
	runSQL(t, ctx, owner, `INSERT INTO public.pages(id,tenant_id,document_id,number,embedding) VALUES ($1,$2,$3,2,$4::text::vector)`, another, a.tenant, a.doc, reference)
	runSQL(t, ctx, owner, `INSERT INTO public.pages(id,tenant_id,document_id,number,embedding) VALUES (uuidv7(),$1,$2,3,$3::text::vector)`, a.tenant, a.doc, searchAxis(0, 0))
	runSQL(t, ctx, owner, `ALTER TABLE public.pages ENABLE TRIGGER maintain_page_search_vector`)
	var n int
	if err := owner.QueryRow(ctx, `SELECT count(*) FROM public.page_search_vectors`).Scan(&n); err != nil || n != 0 {
		t.Fatalf("initial projections = %d, %v", n, err)
	}
	backfill := func(tenant *domain.TenantID, want int) {
		t.Helper()
		deadline, cancel := context.WithTimeout(ctx, 5*time.Second)
		defer cancel()
		got, err := store.BackfillSearchVectors(deadline, pg.OwnerDSN, tenant, 1)
		if err != nil || got != want {
			t.Fatalf("backfill inserted %d rows, %v, want %d", got, err, want)
		}
	}
	if _, err := store.BackfillSearchVectors(ctx, pg.AppDSN, &aID, 1); err == nil {
		t.Fatal("runtime credentials could run the owner backfill")
	}
	locked, err := owner.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = locked.Rollback(context.Background()) }()
	runSQL(t, ctx, locked, `SELECT FROM public.pages WHERE id=$1 FOR UPDATE`, a.page)
	backfill(&aID, 1)
	if err := locked.Rollback(ctx); err != nil {
		t.Fatal(err)
	}
	backfill(&aID, 1)
	backfill(&aID, 0)
	if err := owner.QueryRow(ctx, `SELECT count(*) FROM public.page_search_vectors WHERE tenant_id=$1`, b.tenant).Scan(&n); err != nil || n != 0 {
		t.Fatalf("scoped backfill visited another tenant: %d, %v", n, err)
	}
	// The source clear is uncommitted while backfill runs. Backfill must skip the
	// locked old embedding and must not leave a projection after the clear commits.
	clear, err := owner.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = clear.Rollback(context.Background()) }()
	runSQL(t, ctx, clear, `UPDATE public.pages SET embedding=NULL WHERE id=$1`, b.page)
	backfill(nil, 0)
	if err := clear.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	backfill(nil, 0)
	var mismatches int
	if err := owner.QueryRow(ctx, `SELECT count(*),count(*) FILTER(WHERE public.halfvec_send(s.coarse) IS DISTINCT FROM public.halfvec_send(p.embedding::public.halfvec(1024)))
		FROM public.page_search_vectors s JOIN public.pages p ON p.tenant_id=s.tenant_id AND p.id=s.page_id`).Scan(&n, &mismatches); err != nil || n != 2 || mismatches != 0 {
		t.Fatalf("backfilled projections count=%d mismatches=%d err=%v", n, mismatches, err)
	}
}
