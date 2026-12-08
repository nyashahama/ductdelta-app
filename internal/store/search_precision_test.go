package store_test

import (
	"context"
	"math"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/store"
	"github.com/pgvector/pgvector-go"
)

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
