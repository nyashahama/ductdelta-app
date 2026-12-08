package store

import (
	"context"

	"github.com/jackc/pgx/v5"
	"github.com/riverqueue/river"
	"github.com/riverqueue/river/rivertype"
)

type IngestDocument struct {
	Tenant     string `json:"tenant_id"`
	Document   string `json:"document_id"`
	Generation int    `json:"generation"`
}

func (IngestDocument) Kind() string { return "ingest_document" }

type ProcessPage struct {
	Tenant     string `json:"tenant_id"`
	Document   string `json:"document_id"`
	Page       string `json:"page_id" river:"unique"`
	Number     int    `json:"page_number"`
	Generation int    `json:"generation" river:"unique"`
}

func (ProcessPage) Kind() string { return "process_page" }

type FinishDocument IngestDocument

func (FinishDocument) Kind() string { return "finish_document" }

type EmbedPage struct {
	Tenant string `json:"tenant_id"`
	Page   string `json:"page_id" river:"unique"`
}

func (EmbedPage) Kind() string { return "embed_page" }

type DeleteDocumentObjects struct {
	Tenant    string `json:"tenant_id"`
	Document  string `json:"document_id"`
	SourceKey string `json:"source_key"`
	PageCount int    `json:"page_count"`
}

func (DeleteDocumentObjects) Kind() string { return "delete_document_objects" }

func (s *LibraryStore) enqueue(ctx context.Context, tx pgx.Tx, args river.JobArgs) error {
	opts := &river.InsertOpts{Queue: "ingest", MaxAttempts: 5, UniqueOpts: river.UniqueOpts{
		ByArgs: true, ByState: []rivertype.JobState{rivertype.JobStateAvailable, rivertype.JobStatePending,
			rivertype.JobStateRunning, rivertype.JobStateRetryable, rivertype.JobStateScheduled},
	}}
	switch args.(type) {
	case IngestDocument:
		opts.MaxAttempts = 3
	case EmbedPage:
		opts.Queue, opts.MaxAttempts = "embed", 8
	case DeleteDocumentObjects:
		opts.Queue, opts.MaxAttempts = "data", 8
	case FinishDocument:
		// Every terminal page transition can enqueue this check. A concurrently
		// running check may have observed pending pages before that transition.
		opts.UniqueOpts = river.UniqueOpts{}
	}
	_, err := s.queue.InsertTx(ctx, tx, args, opts)
	return err
}
