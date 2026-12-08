package store

import (
	"context"
	"github.com/jackc/pgx/v5/pgxpool"
)

// QueueAges includes empty queues and omits work scheduled for the future.
func QueueAges(ctx context.Context, pool *pgxpool.Pool) (map[string]float64, error) {
	rows, err := pool.Query(ctx, `SELECT q.name,coalesce(extract(epoch FROM now()-(
 SELECT min(scheduled_at) FROM river.river_job j WHERE queue=q.name AND state IN ('available','retryable','scheduled') AND scheduled_at<=now())),0)::float8
 FROM unnest(ARRAY['urgent','ingest','embed','data','maintenance']) q(name)`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]float64{}
	for rows.Next() {
		var name string
		var seconds float64
		if err := rows.Scan(&name, &seconds); err != nil {
			return nil, err
		}
		out[name] = seconds
	}
	return out, rows.Err()
}
