package store

import (
	"context"

	"github.com/jackc/pgx/v5"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/riverqueue/river"
	"github.com/riverqueue/river/rivertype"
)

func (s *LibraryStore) enqueue(ctx context.Context, tx pgx.Tx, args river.JobArgs) error {
	opts := &river.InsertOpts{Queue: "ingest", MaxAttempts: 5, UniqueOpts: river.UniqueOpts{
		ByArgs: true, ByState: []rivertype.JobState{rivertype.JobStateAvailable, rivertype.JobStatePending,
			rivertype.JobStateRunning, rivertype.JobStateRetryable, rivertype.JobStateScheduled},
	}}
	switch args.(type) {
	case domain.IngestDocument:
		opts.MaxAttempts = 3
	case domain.EmbedPage:
		opts.Queue, opts.MaxAttempts = "embed", 8
	case domain.DeleteDocumentObjects:
		opts.Queue, opts.MaxAttempts = "data", 8
	case domain.FinishDocument:
		// Every terminal page transition can enqueue this check. A concurrently
		// running check may have observed pending pages before that transition.
		opts.UniqueOpts = river.UniqueOpts{}
	}
	_, err := s.queue.InsertTx(ctx, tx, args, opts)
	return err
}
