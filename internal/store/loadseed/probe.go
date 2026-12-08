package loadseed

import (
	"context"
	"errors"
	"fmt"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/nyashahama/ductdelta-app/internal/store"
	vec "github.com/pgvector/pgvector-go"
)

func VerifyRuntime(ctx context.Context, pool *pgxpool.Pool, dir string) error {
	var db string
	connection := pool.Config().ConnConfig
	var socket bool
	err := pool.QueryRow(ctx, `SELECT current_database(), inet_server_addr() IS NULL AND current_setting('listen_addresses')=''`).Scan(&db, &socket)
	if err != nil {
		return err
	}
	if !filepath.IsAbs(dir) || !strings.HasPrefix(filepath.Base(dir), "ductdelta-load-") || db != "ductdelta_load" || connection.Host != filepath.Join(dir, "socket") || !socket {
		return errors.New("load server requires its disposable Unix-socket database")
	}
	return nil
}

type RecallSample struct {
	Tenant     string  `json:"tenant"`
	Documents  int     `json:"documents"`
	RecallAt20 float64 `json:"recall_at_20"`
	HNSWMS     float64 `json:"hnsw_ms"`
	ExactMS    float64 `json:"exact_ms"`
	HNSWPlan   bool    `json:"hnsw_plan"`
}

func Probe(ctx context.Context, pool *pgxpool.Pool, fixture Fixture) ([]RecallSample, error) {
	if len(fixture.Tenants) < 2 {
		return nil, errors.New("recall probe needs small and large tenant fixtures")
	}
	scopes := []Tenant{fixture.Tenants[0], fixture.Tenants[len(fixture.Tenants)-1]}
	out := []RecallSample{}
	for _, tenant := range scopes {
		for topic := range Topics {
			emb := vec.NewVector(Vector(topic, 20261208+uint64(topic))).String() // #nosec G115 -- Topic is a slice index.
			probe := RecallSample{Tenant: tenant.ID, Documents: tenant.Documents}
			approx, latency, plan, err := probeVector(ctx, pool, tenant.ID, emb, false)
			if err != nil {
				return nil, err
			}
			exact, baseline, _, err := probeVector(ctx, pool, tenant.ID, emb, true)
			if err != nil {
				return nil, err
			}
			if len(exact) == 0 || !plan {
				return nil, fmt.Errorf("tenant %s: recall probe returned %d exact and %d approximate, HNSW plan=%t", tenant.ID, len(exact), len(approx), plan)
			}
			matches := 0
			for _, id := range approx {
				if slices.Contains(exact, id) {
					matches++
				}
			}
			probe.RecallAt20 = float64(matches) / float64(len(exact))
			probe.HNSWMS, probe.ExactMS, probe.HNSWPlan = latency, baseline, plan
			out = append(out, probe)
		}
	}
	return out, nil
}

func probeVector(ctx context.Context, pool *pgxpool.Pool, tenant, embedding string, exact bool) ([]string, float64, bool, error) {
	const query = "SELECT id::text FROM pages WHERE status='done' AND embedding IS NOT NULL ORDER BY embedding <=> $1::vector LIMIT 20"
	var ids []string
	var latency float64
	var plan bool
	err := store.WithTenantTx(ctx, pool, tenant, func(tx pgx.Tx) error {
		settings := []string{"SET LOCAL hnsw.iterative_scan=relaxed_order", "SET LOCAL enable_seqscan=off", "SET LOCAL enable_bitmapscan=off", "SET LOCAL enable_sort=off"}
		if exact {
			settings = []string{"SET LOCAL enable_indexscan=off", "SET LOCAL enable_indexonlyscan=off", "SET LOCAL enable_bitmapscan=off"}
		}
		for _, setting := range settings {
			if _, err := tx.Exec(ctx, setting); err != nil {
				return err
			}
		}
		if !exact {
			var explain []byte
			if err := tx.QueryRow(ctx, "EXPLAIN (FORMAT JSON) "+query, embedding).Scan(&explain); err != nil {
				return err
			}
			plan = strings.Contains(string(explain), "pages_embedding")
		}
		start := time.Now()
		rows, err := tx.Query(ctx, query, embedding)
		if err != nil {
			return err
		}
		ids, err = pgx.CollectRows(rows, pgx.RowTo[string])
		latency = float64(time.Since(start)) / float64(time.Millisecond)
		return err
	})
	return ids, latency, plan, err
}
