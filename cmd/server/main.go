// Command server runs the DuctDelta HTTP server.
package main

import (
	"context"
	"errors"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/nyashahama/ductdelta-app/cmd/internal/services"
	"github.com/nyashahama/ductdelta-app/internal/app"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/config"
	"github.com/nyashahama/ductdelta-app/internal/observe"
	"github.com/nyashahama/ductdelta-app/internal/store"
	"github.com/nyashahama/ductdelta-app/internal/web"
	"github.com/riverqueue/river"
)

func main() {
	logger := slog.New(slog.NewJSONHandler(os.Stdout, nil))
	if err := run(logger); err != nil {
		logger.Error("server stopped", "error", err)
		os.Exit(1)
	}
}

func run(logger *slog.Logger) error {
	cfg, err := config.Load(config.Server, os.Getenv)
	if err != nil {
		return err
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	pool, err := store.OpenPool(ctx, cfg.DatabaseURL, cfg.DBMinConns, cfg.DBMaxConns)
	if err != nil {
		return err
	}
	defer pool.Close()
	hub, err := store.OpenNotifyHub(ctx, cfg.DatabaseURL)
	if err != nil {
		return err
	}
	defer hub.Close()
	logger = cfg.Logger(os.Stdout)
	stopMetrics, err := observe.Listen(cfg.MetricsAddr, logger)
	if err != nil {
		return err
	}
	defer stopMetrics()
	mux := web.NewMux(func(probe context.Context) error { return store.Ready(probe, pool) })
	credentials, err := auth.NewCredentials(cfg.AuthCodeSecret)
	if err != nil {
		return err
	}
	queue, err := store.NewEmailQueue(pool)
	if err != nil {
		return err
	}
	identity := app.NewIdentity(store.NewIdentity(pool, queue), credentials)
	queueClient, err := store.NewJobClient(pool, &river.Config{})
	if err != nil {
		return err
	}
	pages := store.NewSearchStore(pool)
	generationCtx, stopGeneration := context.WithCancel(ctx)
	svc, err := services.New(generationCtx, cfg, logger, store.NewSessions(pool), pages, store.NewLibraryStore(pool, queueClient))
	if err != nil {
		stopGeneration()
		return err
	}
	defer func() { stopGeneration(); svc.Diagnosis.Wait() }()
	fieldRepo := store.NewField(pool)
	web.RegisterField(mux, app.NewField(fieldRepo, svc.Library), credentials, web.FieldFeatures{
		Diagnosis: svc.Diagnosis, Sessions: hub, Identity: identity,
		Assistant: app.NewFieldAssistant(svc.Library, fieldRepo, svc.FieldModel, store.NewModelBudget(pool)),
	})
	web.RegisterLibrary(mux, svc.Library, web.Principal, credentials)
	web.RegisterSearch(mux, &app.ManualSearch{Reader: svc.Search, Bundles: pages, Signer: svc.Objects}, web.Principal)
	web.RegisterSessions(mux, svc.Diagnosis, hub, web.Principal)
	web.RegisterTenantData(mux, app.NewTenantData(store.NewTenantData(pool, queueClient), svc.Objects), web.Principal, credentials)
	web.RegisterSync(mux)
	web.RegisterAuth(mux, identity, credentials, strings.HasPrefix(cfg.BaseURL, "https://"))
	srv := &http.Server{
		Addr:              cfg.HTTPAddr,
		BaseContext:       func(net.Listener) context.Context { return ctx },
		Handler:           web.Middleware(cfg, logger, web.Authenticate(identity, credentials, mux)),
		ReadHeaderTimeout: 10 * time.Second,
	}

	serveErr := make(chan error, 1)
	go func() {
		logger.Info("listening", "addr", cfg.HTTPAddr)
		serveErr <- srv.ListenAndServe()
	}()

	select {
	case err := <-serveErr:
		return err
	case <-ctx.Done():
	}

	logger.Info("shutting down", "timeout", cfg.ShutdownTimeout)
	shutdownCtx, cancel := context.WithTimeout(context.Background(), cfg.ShutdownTimeout)
	defer cancel()
	if err := srv.Shutdown(shutdownCtx); err != nil {
		return err
	}
	if err := <-serveErr; !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return nil
}
