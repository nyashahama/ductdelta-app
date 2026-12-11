// Command worker runs DuctDelta's durable background jobs.
package main

import (
	"context"
	"crypto/sha256"
	"log/slog"
	"os"
	"os/signal"
	"syscall"

	"github.com/nyashahama/ductdelta-app/cmd/internal/services"
	"github.com/nyashahama/ductdelta-app/internal/app"
	"github.com/nyashahama/ductdelta-app/internal/brain"
	"github.com/nyashahama/ductdelta-app/internal/config"
	"github.com/nyashahama/ductdelta-app/internal/jobs"
	"github.com/nyashahama/ductdelta-app/internal/library"
	"github.com/nyashahama/ductdelta-app/internal/llm"
	"github.com/nyashahama/ductdelta-app/internal/observe"
	"github.com/nyashahama/ductdelta-app/internal/providers/email"
	"github.com/nyashahama/ductdelta-app/internal/store"
	"github.com/riverqueue/river"
)

func main() {
	if err := start(); err != nil {
		slog.Error("worker stopped", "error", err)
		os.Exit(1)
	}
}

func start() error {
	cfg, err := config.Load(config.Worker, os.Getenv)
	if err != nil {
		return err
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	var sender email.Sender
	if cfg.EmailProvider == "ses" {
		sender, err = email.NewSESSender(ctx, cfg.EmailSESRegion, cfg.EmailFrom, cfg.EmailSESConfigurationSet)
	} else {
		sender, err = email.NewSender(cfg.EmailProvider, cfg.EmailAPIKey, cfg.EmailFrom, cfg.Logger(os.Stdout))
	}
	if err != nil {
		return err
	}
	return run(ctx, cfg, sender)
}

type queueLimits struct {
	urgent, ingest, embed, data, maintenance int
}

func workerLimits(designPoint bool) queueLimits {
	if designPoint {
		// Each of the two design-point instances supplies half the fleet limit.
		return queueLimits{urgent: 20, ingest: 8, embed: 10, data: 4, maintenance: 2}
	}
	return queueLimits{urgent: 10, ingest: 4, embed: 4, data: 2, maintenance: 2}
}

func run(ctx context.Context, cfg config.Config, sender email.Sender) error {
	pool, err := store.OpenPool(ctx, cfg.DatabaseURL, cfg.DBMinConns, cfg.DBMaxConns)
	if err != nil {
		return err
	}
	defer pool.Close()
	if err := store.Ready(ctx, pool); err != nil {
		return err
	}
	workers := river.NewWorkers()
	provider := cfg.EmailProvider
	if provider == "" {
		provider = "log"
	}
	river.AddWorker(workers, &jobs.EmailWorker{Delivery: &app.MailDelivery{
		BaseURL: cfg.BaseURL, Secret: cfg.AuthCodeSecret, Sender: sender, Provider: provider, Ledger: store.NewEmailLedger(pool),
		ProviderScope: sha256.Sum256([]byte(cfg.EmailAPIKey + "\x00" + cfg.EmailFrom)),
	}})
	logger := cfg.Logger(os.Stdout)
	stopMetrics, err := observe.Listen(cfg.MetricsAddr, logger)
	if err != nil {
		return err
	}
	defer stopMetrics()
	inserts, err := store.NewJobClient(pool, &river.Config{})
	if err != nil {
		return err
	}
	manuals := store.NewLibraryStore(pool, inserts)
	sessions := store.NewSessions(pool)
	generationCtx, stopGeneration := context.WithCancel(ctx)
	svc, err := services.New(generationCtx, cfg, logger, sessions, store.NewSearchStore(pool), manuals)
	if err != nil {
		stopGeneration()
		return err
	}
	defer func() { stopGeneration(); svc.Diagnosis.Wait() }()
	periodic, err := jobs.RegisterDiagnosisWorkers(workers, svc.Diagnosis)
	if err != nil {
		return err
	}
	retention, err := jobs.RegisterRetention(workers, &app.Retention{Repository: store.NewRetention(pool), Objects: svc.Objects})
	if err != nil {
		return err
	}
	periodic = append(periodic, retention...)
	var labelModel llm.CallbackModel
	if cfg.AnthropicAPIKey != "" {
		labelModel, err = llm.NewAnthropicLabels(cfg.AnthropicAPIKey)
		if err != nil {
			return err
		}
	}
	labels, err := jobs.RegisterOutcomeLabeller(workers, app.NewOutcomeLabeller(store.NewOutcomeLabels(pool), brain.NewCallbackClassifier(labelModel)))
	if err != nil {
		return err
	}
	periodic = append(periodic, labels)
	limits := workerLimits(cfg.DesignPointWorker)
	queues := map[string]river.QueueConfig{"urgent": {MaxWorkers: limits.urgent}, "maintenance": {MaxWorkers: limits.maintenance}}
	if svc.Objects != nil {
		deps := jobs.LibraryWorkers{Repository: manuals, Objects: svc.Objects, Embedder: svc.Embedder}
		if svc.Analyzer != nil {
			pdf := library.NewPDFium()
			defer func() { _ = pdf.Close() }()
			deps.Renderer, deps.Analyzer = pdf, svc.Analyzer
			deps.ManualSources = jobs.NewManualSources()
			defer func() { _ = deps.ManualSources.Close() }()
			batches := app.NewManualBatches(manuals, store.NewModelBudget(pool), svc.Analyzer, svc.Objects)
			deps.Batches, deps.IngestUseBatch = batches, cfg.IngestUseBatch
			recovery, err := jobs.RegisterManualBatches(workers, batches)
			if err != nil {
				return err
			}
			periodic = append(periodic, recovery)
			queues["ingest"] = river.QueueConfig{MaxWorkers: limits.ingest}
		}
		if svc.Embedder != nil {
			queues["embed"] = river.QueueConfig{MaxWorkers: limits.embed}
		}
		if err := jobs.RegisterLibraryWorkers(workers, deps); err != nil {
			return err
		}
		data, err := jobs.RegisterTenantDataWorkers(workers, app.NewTenantDataWorker(store.NewTenantData(pool, inserts), svc.Objects))
		if err != nil {
			return err
		}
		periodic = append(periodic, data...)
		queues["data"] = river.QueueConfig{MaxWorkers: limits.data}
	}
	client, err := store.NewJobClient(pool, &river.Config{
		Workers: workers, Logger: logger, Queues: queues, PeriodicJobs: periodic,
	})
	if err != nil {
		return err
	}
	events, unsubscribe := client.Subscribe(river.EventKindJobCompleted, river.EventKindJobCancelled, river.EventKindJobFailed, river.EventKindJobSnoozed, river.EventKindJobInterrupted)
	defer unsubscribe()
	observerCtx, stopObserver := context.WithCancel(ctx)
	observerDone := make(chan struct{})
	go func() {
		defer close(observerDone)
		observeJobs(observerCtx, logger, events,
			func(ctx context.Context) (map[string]float64, error) { return store.QueueAges(ctx, pool) },
			func(ctx context.Context) (store.StorageReading, bool, error) {
				return store.StorageObservation(ctx, pool)
			})
	}()
	defer func() { stopObserver(); <-observerDone }()
	if err := client.Start(context.WithoutCancel(ctx)); err != nil {
		return err
	}
	<-ctx.Done()
	grace, cancel := context.WithTimeout(context.Background(), cfg.ShutdownTimeout)
	defer cancel()
	if err := client.Stop(grace); err != nil {
		force, stop := context.WithTimeout(context.Background(), cfg.ShutdownTimeout)
		defer stop()
		return client.StopAndCancel(force)
	}
	return nil
}
