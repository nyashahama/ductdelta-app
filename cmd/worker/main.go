// Command worker runs DuctDelta's durable background jobs.
package main

import (
	"context"
	"log/slog"
	"os"
	"os/signal"
	"syscall"

	"github.com/nyashahama/ductdelta-app/internal/app"
	"github.com/nyashahama/ductdelta-app/internal/config"
	"github.com/nyashahama/ductdelta-app/internal/jobs"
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
	sender, err := email.NewSender(cfg.EmailProvider, cfg.EmailAPIKey, cfg.EmailFrom, cfg.Logger(os.Stdout))
	if err != nil {
		return err
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	return run(ctx, cfg, sender)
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
	river.AddWorker(workers, &jobs.EmailWorker{Delivery: &app.MailDelivery{BaseURL: cfg.BaseURL, Secret: cfg.AuthCodeSecret, Sender: sender}})
	client, err := store.NewJobClient(pool, &river.Config{
		Workers: workers, Logger: cfg.Logger(os.Stdout),
		Queues: map[string]river.QueueConfig{"urgent": {MaxWorkers: 10}, "ingest": {MaxWorkers: 4}, "embed": {MaxWorkers: 4}, "data": {MaxWorkers: 2}, "maintenance": {MaxWorkers: 2}},
	})
	if err != nil {
		return err
	}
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
