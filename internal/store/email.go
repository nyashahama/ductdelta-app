package store

import (
	"context"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/riverqueue/river"
	"github.com/riverqueue/river/riverdriver/riverpgxv5"

	"github.com/nyashahama/ductdelta-app/internal/domain"
)

// NewJobClient binds River to the same database and schema as migrations.
func NewJobClient(pool *pgxpool.Pool, cfg *river.Config) (*river.Client[pgx.Tx], error) {
	cfg.Schema = RiverSchema
	return river.NewClient(riverpgxv5.New(pool), cfg)
}

type EmailQueue struct{ client *river.Client[pgx.Tx] }

func NewEmailQueue(pool *pgxpool.Pool) (*EmailQueue, error) {
	client, err := NewJobClient(pool, &river.Config{})
	if err != nil {
		return nil, err
	}
	return &EmailQueue{client}, nil
}

func (q *EmailQueue) Insert(ctx context.Context, tx pgx.Tx, m domain.EmailMessage) error {
	_, err := q.client.InsertTx(ctx, tx, m, &river.InsertOpts{Queue: "urgent", MaxAttempts: 5, UniqueOpts: river.UniqueOpts{ByArgs: true, ByPeriod: 24 * time.Hour}})
	return err
}
