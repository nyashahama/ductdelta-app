package jobs

import (
	"context"
	"errors"
	"fmt"
	"io"
	"strings"
	"time"

	"github.com/nyashahama/ductdelta-app/internal/app"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/library"
	"github.com/nyashahama/ductdelta-app/internal/llm"
	"github.com/nyashahama/ductdelta-app/internal/providers/blob"
	"github.com/nyashahama/ductdelta-app/internal/providers/embed"
	"github.com/riverqueue/river"
)

type PageAnalyzer interface {
	Analyze(context.Context, string, []byte, llm.ReserveManualCall) (llm.ManualAnalysis, error)
}
type PageEmbedder interface {
	Embed(context.Context, string, string) ([]float32, error)
}

// LibraryRepository defines the database operations the ingest workers use.
type LibraryRepository interface {
	CheckIngestAdmission(context.Context) error
	IngestSource(context.Context, domain.IngestDocument) (domain.IngestSource, error)
	StartIngestPages(context.Context, domain.IngestDocument, int, bool) error
	SavePreparedBatchPage(context.Context, domain.ProcessPage, string, func(context.Context, string) error) error
	FailIngest(context.Context, domain.IngestDocument, string) error
	PendingPageSource(context.Context, domain.ProcessPage) (domain.IngestSource, error)
	CompletePage(context.Context, domain.ProcessPage, domain.ProcessedPage, int, func(context.Context, string) error) error
	FailPage(context.Context, domain.ProcessPage, int, string, bool) error
	FinishIngest(context.Context, domain.FinishDocument) error
	TextForEmbedding(context.Context, domain.EmbedPage) (string, error)
	CompleteEmbedding(context.Context, domain.EmbedPage, string, []float32) error
	PrepareManualPurge(context.Context, string, string) (ready, removeSource bool, err error)
	MarkUploadPurged(context.Context, string, string) error
	ReserveManualModelCall(context.Context, domain.TenantID, string, float64) (func(context.Context, llm.TurnUsage) error, error)
}

type LibraryWorkers struct {
	Repository     LibraryRepository
	Objects        blob.Store
	Renderer       library.Renderer
	Analyzer       PageAnalyzer
	Embedder       PageEmbedder
	Batches        *app.ManualBatches
	IngestUseBatch bool
	ManualSources  *ManualSources
}

func RegisterLibraryWorkers(workers *river.Workers, deps LibraryWorkers) error {
	if deps.Repository == nil || deps.Objects == nil {
		return errors.New("library workers require repository and object storage")
	}
	err := addLibraryWorker(workers, 5*time.Minute, deps.deleteObjects)
	if deps.Analyzer != nil {
		if deps.Renderer == nil {
			return errors.New("page extraction requires a PDF renderer")
		}
		err = errors.Join(err,
			addIngestWorker(workers, 5*time.Minute, deps.Repository.CheckIngestAdmission, deps.ingest),
			addIngestWorker(workers, 2*time.Minute, deps.Repository.CheckIngestAdmission, deps.process),
			addIngestWorker(workers, 15*time.Second, deps.Repository.CheckIngestAdmission, func(ctx context.Context, job *river.Job[domain.FinishDocument]) error {
				return deps.Repository.FinishIngest(ctx, job.Args)
			}))
	}
	if deps.Embedder != nil {
		err = errors.Join(err, addIngestWorker(workers, 30*time.Second, deps.Repository.CheckIngestAdmission, deps.embed))
	}
	return err
}

type libraryWorker[T river.JobArgs] struct {
	river.WorkerDefaults[T]
	timeout time.Duration
	work    func(context.Context, *river.Job[T]) error
}

func (w *libraryWorker[T]) Timeout(*river.Job[T]) time.Duration { return w.timeout }
func (w *libraryWorker[T]) Work(ctx context.Context, job *river.Job[T]) error {
	return w.work(ctx, job)
}
func addLibraryWorker[T river.JobArgs](workers *river.Workers, timeout time.Duration, fn func(context.Context, *river.Job[T]) error) error {
	return river.AddWorkerSafely(workers, &libraryWorker[T]{timeout: timeout, work: fn})
}

func addIngestWorker[T river.JobArgs](workers *river.Workers, timeout time.Duration, admission func(context.Context) error, fn func(context.Context, *river.Job[T]) error) error {
	return addLibraryWorker(workers, timeout, func(ctx context.Context, job *river.Job[T]) error {
		if err := admission(ctx); err != nil {
			return snoozeStoragePressure(err)
		}
		return fn(ctx, job)
	})
}

func snoozeStoragePressure(err error) error {
	if errors.Is(err, domain.ErrStoragePressure) {
		return river.JobSnooze(domain.StoragePressureRetry)
	}
	return err
}

func (d LibraryWorkers) ingest(ctx context.Context, job *river.Job[domain.IngestDocument]) error {
	a := job.Args
	source, err := d.Repository.IngestSource(ctx, a)
	if errors.Is(err, domain.ErrNotFound) {
		return nil
	}
	if err != nil {
		return err
	}
	file, err := d.openManual(ctx, a.Tenant, source)
	if err == nil {
		defer func() { _ = file.Close() }()
		var count int
		count, err = d.Renderer.Count(ctx, file, source.Bytes)
		if err == nil {
			err = d.Repository.StartIngestPages(ctx, a, count, d.IngestUseBatch && d.Batches != nil && count > 20 && a.Generation == 1)
		}
	}
	if err == nil {
		return nil
	}
	var reason string
	switch {
	case errors.Is(err, library.ErrInvalidPDF):
		reason = library.ErrInvalidPDF.Error()
	case errors.Is(err, library.ErrEncryptedPDF):
		reason = library.ErrEncryptedPDF.Error()
	case errors.Is(err, domain.ErrLibraryPageLimit):
		reason = domain.ErrLibraryPageLimit.Error()
	case errors.Is(err, library.ErrPDFPageCount):
		reason = library.ErrPDFPageCount.Error()
	case errors.Is(err, errManualChanged):
		reason = errManualChanged.Error()
	}
	terminal := reason != ""
	if terminal || job.Attempt >= job.MaxAttempts {
		if reason == "" {
			reason = "The manual could not be opened after automatic retries."
		}
		statusCtx, cancel := libraryStatusContext(ctx)
		defer cancel()
		if updateErr := d.Repository.FailIngest(statusCtx, a, reason); updateErr != nil {
			return errors.Join(err, updateErr)
		}
	}
	if terminal {
		return river.JobCancel(err)
	}
	return err
}

func (d LibraryWorkers) process(ctx context.Context, job *river.Job[domain.ProcessPage]) error {
	a := job.Args
	source, err := d.Repository.PendingPageSource(ctx, a)
	if errors.Is(err, domain.ErrNotFound) {
		return nil
	}
	if err != nil {
		return err
	}
	err = d.renderAndStore(ctx, a, source, job.Attempt)
	if err == nil || errors.Is(err, domain.ErrNotFound) {
		return nil
	}
	if errors.Is(err, domain.ErrModelBudgetExhausted) {
		return river.JobSnooze(time.Hour)
	}
	if errors.Is(err, app.ErrManualBatchPending) {
		return river.JobSnooze(30 * time.Second)
	}
	if errors.Is(err, app.ErrManualBatchFailed) {
		statusCtx, cancel := libraryStatusContext(ctx)
		defer cancel()
		if stateErr := d.Repository.FailPage(statusCtx, a, job.Attempt, "The batch provider did not complete this page. Retry the page to use synchronous ingestion.", true); stateErr != nil {
			return errors.Join(err, stateErr)
		}
		return river.JobCancel(err)
	}
	statusCtx, cancel := libraryStatusContext(ctx)
	defer cancel()
	return errors.Join(err, d.Repository.FailPage(statusCtx, a, job.Attempt, "The page could not be processed.", job.Attempt >= job.MaxAttempts))
}

func (d LibraryWorkers) renderAndStore(ctx context.Context, a domain.ProcessPage, source domain.IngestSource, attempt int) error {
	var analyzed llm.ManualAnalysis
	var rendered library.RenderedPage
	var err error
	if source.UsesBatch {
		if d.Batches == nil {
			return fmt.Errorf("batch ingestion service is unavailable")
		}
		text := source.PreparedText
		if source.PreparedImage == nil {
			rendered, err = d.renderPage(ctx, a, source)
			if err != nil {
				return err
			}
			text = rendered.Text
			if err := d.Repository.SavePreparedBatchPage(ctx, a, text, d.pageImageWriter(rendered.PNG)); err != nil {
				return err
			}
		}
		analyzed, err = d.Batches.Analyze(ctx, a, text)
	} else {
		rendered, err = d.renderPage(ctx, a, source)
		if err != nil {
			return err
		}
		tenant, parseErr := domain.ParseTenantID(a.Tenant)
		if parseErr != nil {
			return parseErr
		}
		analyzed, err = d.Analyzer.Analyze(ctx, rendered.Text, rendered.PNG, func(ctx context.Context, purpose string, maximum float64) (func(context.Context, llm.TurnUsage) error, error) {
			return d.Repository.ReserveManualModelCall(ctx, tenant, purpose, maximum)
		})
	}
	if err != nil {
		return err
	}
	page := domain.ProcessedPage{Text: analyzed.Text, TextSource: analyzed.TextSource, Kind: analyzed.Kind, Warnings: analyzed.Warnings}
	for _, fault := range analyzed.Faults {
		page.Faults = append(page.Faults, domain.PageFault{Code: fault.Code, Meaning: fault.Meaning, ProbableCauses: fault.ProbableCauses})
	}
	for _, part := range analyzed.Parts {
		page.Parts = append(page.Parts, domain.PagePart{Number: part.Number, Description: part.Description})
	}
	write := d.pageImageWriter(rendered.PNG)
	if source.UsesBatch {
		write = func(context.Context, string) error { return nil }
	}
	return d.Repository.CompletePage(ctx, a, page, attempt, write)
}

func (d LibraryWorkers) renderPage(ctx context.Context, a domain.ProcessPage, source domain.IngestSource) (library.RenderedPage, error) {
	file, err := d.openManual(ctx, a.Tenant, source)
	if err != nil {
		return library.RenderedPage{}, err
	}
	defer func() { _ = file.Close() }()
	return d.Renderer.Render(ctx, file, source.Bytes, a.Number)
}

func (d LibraryWorkers) pageImageWriter(png []byte) func(context.Context, string) error {
	return func(ctx context.Context, key string) error {
		putCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
		defer cancel()
		return d.Objects.Put(putCtx, key, "image/png", png)
	}
}

func (d LibraryWorkers) embed(ctx context.Context, job *river.Job[domain.EmbedPage]) error {
	text, err := d.Repository.TextForEmbedding(ctx, job.Args)
	if errors.Is(err, domain.ErrNotFound) {
		return nil
	}
	if err != nil {
		return err
	}
	if strings.TrimSpace(text) == "" {
		return nil
	}
	values, err := d.Embedder.Embed(ctx, text, embed.Document)
	if err != nil {
		return err
	}
	if len(values) != embed.Dimensions {
		return fmt.Errorf("unexpected page embedding dimensions")
	}
	return d.Repository.CompleteEmbedding(ctx, job.Args, text, values)
}

func (d LibraryWorkers) deleteObjects(ctx context.Context, job *river.Job[domain.DeleteDocumentObjects]) error {
	a := job.Args
	tenant, tenantErr := domain.ParseTenantID(a.Tenant)
	document, documentErr := domain.ParseDocumentID(a.Document)
	if tenantErr != nil || documentErr != nil || tenant.String() != a.Tenant || document.String() != a.Document ||
		!strings.HasPrefix(a.SourceKey, "t/"+a.Tenant+"/uploads/") || a.PageCount < 0 || a.PageCount > library.MaxManualPages {
		return river.JobCancel(fmt.Errorf("invalid document deletion arguments"))
	}
	ready, removeSource, err := d.Repository.PrepareManualPurge(ctx, a.Tenant, a.SourceKey)
	if err != nil {
		return err
	}
	if !ready {
		return river.JobSnooze(5 * time.Minute)
	}
	for index := 1; index <= a.PageCount; index++ {
		if err := d.Objects.Delete(ctx, domain.PageImageKey(a.Tenant, a.Document, index)); err != nil {
			return err
		}
	}
	if !removeSource {
		return nil
	}
	if err := d.Objects.Delete(ctx, a.SourceKey); err != nil {
		return err
	}
	return d.Repository.MarkUploadPurged(ctx, a.Tenant, a.SourceKey)
}

var errManualChanged = errors.New("uploaded manual no longer matches its SHA-256 digest")

func (d LibraryWorkers) openManual(ctx context.Context, rawTenant string, source domain.IngestSource) (io.ReadSeekCloser, error) {
	if d.ManualSources == nil {
		return openVerifiedManual(ctx, "", source, d.Objects.Get)
	}
	tenant, err := domain.ParseTenantID(rawTenant)
	if err != nil {
		return nil, err
	}
	return d.ManualSources.open(ctx, tenant, source, d.Objects.Get)
}

func libraryStatusContext(ctx context.Context) (context.Context, context.CancelFunc) {
	return context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
}
