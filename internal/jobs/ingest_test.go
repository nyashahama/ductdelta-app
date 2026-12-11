package jobs

import (
	"context"
	"crypto/sha256"
	"io"
	"strings"
	"testing"

	"github.com/nyashahama/ductdelta-app/internal/app"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/library"
	"github.com/nyashahama/ductdelta-app/internal/providers/blob"
	"github.com/riverqueue/river"
)

func TestIngestWorkerSelectsBatchOnlyForEnabledLargeFirstPass(t *testing.T) {
	for _, tc := range []struct {
		name       string
		pages      int
		generation int
		enabled    bool
		wantBatch  bool
	}{
		{"default", 21, 1, false, false},
		{"threshold", 20, 1, true, false},
		{"large", 21, 1, true, true},
		{"retry", 21, 2, true, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			repo := &batchSelectionRepository{}
			worker := LibraryWorkers{Repository: repo, Objects: batchSelectionObjects{}, Renderer: batchSelectionRenderer{pages: tc.pages},
				Batches: new(app.ManualBatches), IngestUseBatch: tc.enabled}
			job := &river.Job[domain.IngestDocument]{Args: domain.IngestDocument{Generation: tc.generation}}
			if err := worker.ingest(t.Context(), job); err != nil {
				t.Fatal(err)
			}
			if repo.pages != tc.pages || repo.batch != tc.wantBatch {
				t.Fatalf("persisted ingest plan: %d pages, batch %v", repo.pages, repo.batch)
			}
		})
	}
}

const batchSelectionPDF = "%PDF-Synthetic"

type batchSelectionRepository struct {
	LibraryRepository
	pages int
	batch bool
}

func (*batchSelectionRepository) IngestSource(context.Context, domain.IngestDocument) (domain.IngestSource, error) {
	digest := sha256.Sum256([]byte(batchSelectionPDF))
	return domain.IngestSource{Key: "test.pdf", Bytes: int64(len(batchSelectionPDF)), SHA256: digest[:]}, nil
}

func (r *batchSelectionRepository) StartIngestPages(_ context.Context, _ domain.IngestDocument, pages int, batch bool) error {
	r.pages, r.batch = pages, batch
	return nil
}

type batchSelectionObjects struct{ blob.Store }

func (batchSelectionObjects) Get(context.Context, string) (io.ReadCloser, error) {
	return io.NopCloser(strings.NewReader(batchSelectionPDF)), nil
}

type batchSelectionRenderer struct {
	library.Renderer
	pages int
}

func (r batchSelectionRenderer) Count(context.Context, io.ReadSeeker, int64) (int, error) {
	return r.pages, nil
}
