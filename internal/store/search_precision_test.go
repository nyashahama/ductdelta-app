package store_test

import (
	"context"
	"errors"
	"math"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/store"
	"github.com/pgvector/pgvector-go"
)

func TestSearchKeepsWinnerOutsideExactSeedCutoff(t *testing.T) {
	searcher, tenant, model, pg := searchFixture(t, 40)
	ctx := t.Context()
	owner, err := pgx.Connect(ctx, pg.OwnerDSN)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = owner.Close(context.Background()) }()
	query := make([]float32, 1024)
	query[0] = 1
	rows, err := owner.Query(ctx, `WITH changed AS (
		UPDATE pages p SET embedding=((CASE WHEN number=1
			THEN ARRAY[1.00048::real,1.00050::real]
			ELSE ARRAY[1.00051::real,1.00055::real] END) || array_fill(0::real,ARRAY[1022]))::vector
		FROM documents d WHERE d.id=p.document_id AND d.tenant_id=$1 AND d.title='Manual 0'
		RETURNING p.number,p.embedding
	) SELECT embedding <=> $2::text::vector,
	         search_halfvector(embedding) <=> search_halfvector($2::text::vector)
	  FROM changed WHERE number IN (1,2) ORDER BY number`, tenant.String(), pgvector.NewVector(query).String())
	if err != nil {
		t.Fatal(err)
	}
	type distances struct{ Exact, Coarse float64 }
	pair, err := pgx.CollectRows(rows, pgx.RowToStructByPos[distances])
	if err != nil || len(pair) != 2 {
		t.Fatalf("seed distances: %v, %v", pair, err)
	}
	// All 39 seed alternatives have the second row's scores. A cutoff with
	// zero error margin would exclude the actual winner, including after reranking the seeds.
	if pair[0].Exact >= pair[1].Exact || pair[0].Coarse <= math.Max(pair[1].Exact, pair[1].Coarse) {
		t.Fatalf("fixture does not invert the first full and coarse ranks: %v", pair)
	}
	req := domain.SearchRequest{Query: "unmatched", EquipmentModelID: &model}
	result, err := searcher.Search(ctx, tenant, req)
	if err != nil || len(result.Hits) == 0 || result.Hits[0].PageNumber != 1 {
		t.Fatalf("full precision winner: %+v, %v", result.Hits, err)
	}

	// After an extension upgrade, legacy projections must not affect ranking
	// until that version's conversion and distance kernels are certified.
	winner := result.Hits[0].PageID
	bootstrap := connectOwner(t, ctx, pg.BootstrapDSN)
	runSQL(t, ctx, bootstrap, `UPDATE pg_catalog.pg_extension SET extversion='uncertified-test' WHERE extname='vector'`)
	runSQL(t, ctx, owner, `UPDATE public.page_search_vectors SET coarse=$2::text::public.halfvec WHERE page_id=$1`, winner.String(), searchAxis(0, -1))
	if _, err := store.BackfillSearchVectors(ctx, pg.OwnerDSN, nil, 10); !errors.Is(err, domain.ErrDegraded) {
		t.Fatalf("backfill on an uncertified version: %v", err)
	}
	result, err = searcher.Search(ctx, tenant, req)
	if err != nil || len(result.Hits) == 0 || result.Hits[0].PageID != winner {
		t.Fatalf("canonical winner after extension change: %+v, %v", result.Hits, err)
	}
}

func TestSearchMatchesExactCosineWithNearTiesAndMissingVectors(t *testing.T) {
	_, tenant, model, pg := searchFixture(t, 64)
	ctx := t.Context()
	owner, err := pgx.Connect(ctx, pg.OwnerDSN)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = owner.Close(context.Background()) }()
	var doc string
	if err := owner.QueryRow(ctx, "SELECT id::text FROM documents WHERE tenant_id=$1 AND title='Manual 0'", tenant.String()).Scan(&doc); err != nil {
		t.Fatal(err)
	}
	// The nearby vectors round to the same half precision coordinates. Their
	// original cosine distances increase in the opposite order to their IDs.
	_, err = owner.Exec(ctx, `UPDATE pages SET embedding=CASE WHEN number=35 THEN NULL ELSE (CASE
		WHEN number=32 THEN ARRAY[8::real,0::real]
		WHEN number=33 THEN ARRAY[0.99::real,0.01::real]
		WHEN number=34 THEN ARRAY[0::real,0::real]
		WHEN number>50 THEN ARRAY[0::real,1::real]
		ELSE ARRAY[1::real,(1.0 + number*0.000005)::real]
		END || array_fill(0::real,ARRAY[1022]))::vector END
		WHERE document_id=$1`, doc)
	if err != nil {
		t.Fatal(err)
	}
	// Simulate a previously embedded page waiting for the upgrade backfill.
	tag, err := owner.Exec(ctx, `DELETE FROM page_search_vectors v USING pages p
		WHERE v.page_id=p.id AND p.document_id=$1 AND p.number=33`, doc)
	if err != nil || tag.RowsAffected() != 1 {
		t.Fatalf("remove upgrade projection: %v, %v", tag, err)
	}

	pool, err := store.OpenPool(ctx, pg.AppDSN, 0, 3)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	ranking := store.NewSearchStore(pool)
	for _, scale := range []float32{1, 8} {
		vector := make([]float32, 1024)
		vector[0] = scale
		req := domain.SearchRequest{Query: "unmatched", EquipmentModelID: &model, Limit: 20}
		result, err := ranking.RankPages(ctx, tenant, req, nil, nil, vector)
		if err != nil {
			t.Fatal(err)
		}
		var expected []string
		err = store.WithTenantTx(ctx, pool, tenant.String(), func(tx pgx.Tx) error {
			rows, err := tx.Query(ctx, `SELECT id::text FROM pages
				WHERE status='done' AND document_id=$1 AND embedding IS NOT NULL
				ORDER BY (embedding <=> $2::text::vector) + 0.0, id LIMIT 20`, doc, pgvector.NewVector(vector).String())
			if err == nil {
				expected, err = pgx.CollectRows(rows, pgx.RowTo[string])
			}
			return err
		})
		if err != nil || len(expected) != 20 || len(result.Hits) != len(expected) {
			t.Fatalf("query scale %v: expected %d, returned %d, err=%v", scale, len(expected), len(result.Hits), err)
		}
		for i, hit := range result.Hits {
			if hit.PageID.String() != expected[i] || math.Abs(hit.Score-1/float64(61+i)) > 1e-15 {
				t.Fatalf("query scale %v at rank %d: %+v, exact page %s", scale, i+1, hit, expected[i])
			}
		}
	}
}
