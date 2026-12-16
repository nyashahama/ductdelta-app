//go:build browser

package main

import (
	"context"
	"errors"
	"io"
	"strings"
	"testing"
	"time"

	"github.com/nyashahama/ductdelta-app/internal/app"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/jobs"
	"github.com/nyashahama/ductdelta-app/internal/library"
	"github.com/nyashahama/ductdelta-app/internal/llm"
	"github.com/nyashahama/ductdelta-app/internal/providers/blob"
	"github.com/nyashahama/ductdelta-app/internal/providers/embed"
	"github.com/nyashahama/ductdelta-app/internal/store"
	"github.com/nyashahama/ductdelta-app/internal/store/browserseed"
	"github.com/riverqueue/river"
)

// Run only the data and library queues. Login codes stay in the disposable cluster.
// File uploads and rejected-row reports use the same local object store.
func startOfficeFixture(t *testing.T, dsn, origin string, tenant domain.TenantID, asset string) {
	t.Helper()
	ctx := t.Context()
	workers := river.NewWorkers()
	pool, err := store.OpenPool(ctx, dsn, 0, 5)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	if err := browserseed.Office(ctx, pool, tenant, asset); err != nil {
		t.Fatal(err)
	}
	files, err := blob.NewS3(blob.S3Config{Endpoint: origin, Bucket: "fixture", AccessKey: "fixture", SecretKey: "fixture"})
	if err != nil {
		t.Fatal(err)
	}
	queue, err := store.NewJobClient(pool, &river.Config{Workers: workers, Queues: map[string]river.QueueConfig{
		"data": {MaxWorkers: 2}, "ingest": {MaxWorkers: 1}, "embed": {MaxWorkers: 1},
	}, FetchPollInterval: 500 * time.Millisecond, FetchCooldown: 50 * time.Millisecond})
	if err != nil {
		t.Fatal(err)
	}
	if _, err = jobs.RegisterTenantDataWorkers(workers, app.NewTenantDataWorker(store.NewTenantData(pool, queue), smallCSVReports{files})); err != nil {
		t.Fatal(err)
	}
	renderer := library.NewPDFium()
	t.Cleanup(func() { _ = renderer.Close() })
	if err = jobs.RegisterLibraryWorkers(workers, jobs.LibraryWorkers{
		Repository: store.NewLibraryStore(pool, queue), Objects: files, Renderer: renderer,
		Analyzer: fixtureAnalysis{}, Embedder: fixtureAnalysis{},
	}); err != nil {
		t.Fatal(err)
	}
	if err = queue.Start(ctx); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		stop, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := queue.Stop(stop); err != nil {
			t.Error(err)
		}
	})
}

// Preserve the rendered PDF content. No paid document model runs in the fixture.
type fixtureAnalysis struct{}

func (fixtureAnalysis) Embed(context.Context, string, string) ([]float32, error) {
	embedding := make([]float32, embed.Dimensions)
	embedding[0] = 1
	return embedding, nil
}

func (fixtureAnalysis) Analyze(_ context.Context, text string, image []byte, _ llm.ReserveManualCall) (llm.ManualAnalysis, error) {
	if !strings.Contains(text, "Synthetic duct manual") || len(image) == 0 {
		return llm.ManualAnalysis{}, errors.New("expected the rendered one-page fixture")
	}
	return llm.ManualAnalysis{Text: text, TextSource: "pdf", Kind: "spec"}, nil
}

// Fixture reports contain just a few rows. The local object store supports
// single PUTs. TestMultipartFinalExport exercises the full provider protocol.
type smallCSVReports struct{ *blob.S3 }

func (s smallCSVReports) UploadStream(ctx context.Context, key, contentType string, source io.Reader) error {
	data, err := io.ReadAll(source)
	if err != nil {
		return err
	}
	return s.Put(ctx, key, contentType, data)
}
