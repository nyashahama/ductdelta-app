package store_test

import (
	"errors"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/nyashahama/ductdelta-app/internal/store"
	"github.com/nyashahama/ductdelta-app/internal/testkit"
	"github.com/pgvector/pgvector-go"
)

func searchAxis(axis int, magnitude float32) string {
	coords := make([]float32, 1024)
	coords[axis] = magnitude
	return pgvector.NewVector(coords).String()
}

func TestSearchVectorProjectionMaintainedByExistingWriters(t *testing.T) {
	ctx := t.Context()
	pg := testkit.StartPostgres(t)
	if err := store.MigrateUp(ctx, pg.OwnerDSN); err != nil {
		t.Fatal(err)
	}
	owner := connectOwner(t, ctx, pg.OwnerDSN)
	a := seedServiceFixture(t, ctx, owner, "Search vectors A")
	b := seedServiceFixture(t, ctx, owner, "Search vectors B")
	pool, err := store.OpenPool(ctx, pg.AppDSN, 0, 4)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	inTenant := func(tenant string, fn func(pgx.Tx) error) {
		t.Helper()
		if err := store.WithTenantTx(ctx, pool, tenant, fn); err != nil {
			t.Fatal(err)
		}
	}
	page := uuidText(t, ctx, owner)
	literal := searchAxis(0, 1)
	inTenant(a.tenant, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `CREATE TEMP TABLE page_search_vectors(tenant_id uuid,page_id uuid,coarse halfvec) ON COMMIT DROP`); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO public.pages(id,tenant_id,document_id,number,embedding) VALUES($1,$2,$3,2,$4::text::vector)`, page, a.tenant, a.doc, literal); err != nil {
			return err
		}
		var exact, shadowEmpty bool
		err := tx.QueryRow(ctx, `SELECT public.halfvec_send(coarse)=public.halfvec_send($2::text::vector::halfvec(1024)),
			NOT EXISTS(SELECT FROM pg_temp.page_search_vectors) FROM public.page_search_vectors WHERE page_id=$1`, page, literal).Scan(&exact, &shadowEmpty)
		if err == nil && (!exact || !shadowEmpty) {
			t.Fatal("existing INSERT did not put the exact direct cast in the public projection")
		}
		return err
	})
	update := func(value any) {
		t.Helper()
		inTenant(a.tenant, func(tx pgx.Tx) error {
			_, err := tx.Exec(ctx, `UPDATE public.pages SET embedding=$2::text::vector WHERE id=$1`, page, value)
			return err
		})
	}
	assertProjection := func(expected any) {
		t.Helper()
		inTenant(a.tenant, func(tx pgx.Tx) error {
			var matches bool
			err := tx.QueryRow(ctx, `SELECT CASE WHEN $2::text IS NULL THEN NOT EXISTS(SELECT FROM public.page_search_vectors WHERE page_id=$1)
				ELSE EXISTS(SELECT FROM public.page_search_vectors WHERE page_id=$1 AND public.halfvec_send(coarse)=public.halfvec_send($2::text::vector::halfvec(1024))) END`, page, expected).Scan(&matches)
			if err == nil && !matches {
				t.Fatal("projection disagrees with the canonical embedding")
			}
			return err
		})
	}
	for _, magnitude := range []float32{0, 0.499, 0.5, 2, 2.001} {
		value := searchAxis(1, magnitude)
		update(value)
		if magnitude >= 0.5 && magnitude <= 2 {
			assertProjection(value)
		} else {
			assertProjection(nil)
		}
	}
	update(nil)
	assertProjection(nil)
	update(literal)
	inTenant(b.tenant, func(tx pgx.Tx) error {
		var count int
		err := tx.QueryRow(ctx, `SELECT count(*) FROM public.page_search_vectors WHERE page_id=$1`, page).Scan(&count)
		if count != 0 {
			t.Fatal("another tenant could read the projection")
		}
		return err
	})
	for _, query := range []string{
		`DELETE FROM public.page_search_vectors`,
		`UPDATE public.page_search_vectors SET coarse=coarse`,
		`INSERT INTO public.page_search_vectors SELECT * FROM public.page_search_vectors`,
	} {
		err := store.WithTenantTx(ctx, pool, a.tenant, func(tx pgx.Tx) error { _, err := tx.Exec(ctx, query); return err })
		var pgErr *pgconn.PgError
		if !errors.As(err, &pgErr) || pgErr.Code != "42501" {
			t.Fatalf("nonowner projection write error = %v", err)
		}
	}
	bootstrap := connectOwner(t, ctx, pg.BootstrapDSN)
	var version string
	if err := bootstrap.QueryRow(ctx, `SELECT extversion FROM pg_catalog.pg_extension WHERE extname='vector'`).Scan(&version); err != nil {
		t.Fatal(err)
	}
	runSQL(t, ctx, bootstrap, `UPDATE pg_catalog.pg_extension SET extversion='uncertified-test' WHERE extname='vector'`)
	update(literal)
	assertProjection(nil)
	runSQL(t, ctx, bootstrap, `UPDATE pg_catalog.pg_extension SET extversion=$1 WHERE extname='vector'`, version)
	update(literal)
	assertProjection(literal)
	inTenant(a.tenant, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `DELETE FROM public.documents WHERE id=$1`, a.doc)
		return err
	})
	assertProjection(nil)
}
