// Command loadtest runs a local, isolated harness against the production HTTP
// handlers and tenant store, using deterministic paid-provider substitutes.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/nyashahama/ductdelta-app/internal/app"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/brain"
	"github.com/nyashahama/ductdelta-app/internal/config"
	"github.com/nyashahama/ductdelta-app/internal/library"
	"github.com/nyashahama/ductdelta-app/internal/llm"
	"github.com/nyashahama/ductdelta-app/internal/store"
	"github.com/nyashahama/ductdelta-app/internal/store/loadseed"
	"github.com/nyashahama/ductdelta-app/internal/web"
)

func main() {
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	if err := run(ctx, os.Args[1:]); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
func run(ctx context.Context, args []string) error {
	if len(args) == 0 {
		return errors.New("usage: loadtest seed|migrate|probe|serve [flags]")
	}
	flags := flag.NewFlagSet(args[0], flag.ContinueOnError)
	root := flags.String("run-dir", "", "disposable run directory")
	profile := flags.String("profile", "smoke", "seed dataset profile")
	listen := flags.String("listen", "127.0.0.1:18391", "loopback server address")
	if err := flags.Parse(args[1:]); err != nil {
		return err
	}
	path := *root + "/fixture.json"
	switch args[0] {
	case "migrate":
		dsn := os.Getenv("DD_LOAD_OWNER_DSN")
		if err := loadseed.CheckOwnerDSN(ctx, dsn, *root); err != nil {
			return err
		}
		return store.MigrateUp(ctx, dsn)
	case "seed":
		spec, err := loadseed.ProfileFor(*profile)
		if err != nil {
			return err
		}
		dsn := os.Getenv("DD_LOAD_OWNER_DSN")
		if err := loadseed.CheckOwnerDSN(ctx, dsn, *root); err != nil {
			return err
		}
		if err := store.MigrateUp(ctx, dsn); err != nil {
			return err
		}
		fixture, err := loadseed.Seed(ctx, dsn, *root, spec, os.Stderr)
		if err != nil {
			return err
		}
		wire, err := json.Marshal(fixture)
		if err != nil {
			return err
		}
		return os.WriteFile(path, wire, 0600)
	case "serve", "probe":
		dsn := os.Getenv("DD_LOAD_APP_DSN")
		if err := loadseed.CheckDSN(dsn, *root, "ductdelta_app"); err != nil {
			return err
		}
		pool, err := store.OpenPool(ctx, dsn, 0, 20)
		if err != nil {
			return err
		}
		defer pool.Close()
		if err := loadseed.VerifyRuntime(ctx, pool, *root); err != nil {
			return err
		}
		if args[0] == "probe" {
			wire, err := os.ReadFile(path)
			if err != nil {
				return err
			}
			var fixture loadseed.Fixture
			if err := json.Unmarshal(wire, &fixture); err != nil {
				return err
			}
			samples, err := loadseed.Probe(ctx, pool, fixture)
			if err != nil {
				return err
			}
			return json.NewEncoder(os.Stdout).Encode(samples)
		}
		hub, err := store.OpenNotifyHub(ctx, dsn)
		if err != nil {
			return err
		}
		defer hub.Close()
		credentials, err := auth.NewCredentials(loadseed.AuthSecret())
		if err != nil {
			return err
		}
		queue, err := store.NewEmailQueue(pool)
		if err != nil {
			return err
		}
		identity := app.NewIdentity(store.NewIdentity(pool, queue), credentials)
		sessions := store.NewSessions(pool)
		pages := store.NewSearchStore(pool)
		search := library.NewSearcher(pages, fixtureEmbedder{})
		brainEngine := brain.New(fixtureStepModel{}, nil)
		log := slog.New(slog.NewTextHandler(io.Discard, nil))
		diagnosis := app.NewDiagnosis(sessions, brainEngine, ctx, log)
		mux := web.NewMux(func(probe context.Context) error { return store.Ready(probe, pool) })
		web.RegisterField(mux, app.NewField(store.NewField(pool)), credentials)
		web.RegisterSearch(mux, &app.ManualSearch{Reader: search, Bundles: pages}, web.Principal)
		web.RegisterSessions(mux, diagnosis, hub, web.Principal)
		handler := web.Middleware(config.Config{BaseURL: "http://" + *listen}, log, web.Authenticate(identity, credentials, mux))
		server := &http.Server{Handler: handler, ReadHeaderTimeout: 5 * time.Second, BaseContext: func(net.Listener) context.Context { return ctx }}
		err = serve(ctx, server, *listen)
		diagnosis.Wait()
		return err
	default:
		return errors.New("usage: loadtest seed|migrate|probe|serve [flags]")
	}
}

func serve(ctx context.Context, s *http.Server, addr string) error {
	host, _, err := net.SplitHostPort(addr)
	if err != nil || host != "127.0.0.1" {
		return errors.New("load server must bind to IPv4 loopback")
	}
	var config net.ListenConfig
	listener, err := config.Listen(ctx, "tcp", addr)
	if err != nil {
		return err
	}
	closed := make(chan error, 1)
	go func() { closed <- s.Serve(listener) }()
	select {
	case err := <-closed:
		return err
	case <-ctx.Done():
		shutdown, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		return s.Shutdown(shutdown)
	}
}

type fixtureEmbedder struct{}

func (fixtureEmbedder) Embed(_ context.Context, query, _ string) ([]float32, error) {
	index := 0
	for i, topic := range loadseed.Topics {
		if strings.Contains(strings.ToLower(query), topic) {
			index = i
			break
		}
	}
	return loadseed.Vector(index, 20261208+uint64(index)), nil // #nosec G115 -- Index is zero or a slice index.
}

type fixtureStepModel struct{}

func (fixtureStepModel) Turn(ctx context.Context, _ llm.TurnRequest) (llm.TurnResult, error) {
	delay := time.NewTimer(200 * time.Millisecond)
	defer delay.Stop()
	select {
	case <-ctx.Done():
		return llm.TurnResult{}, ctx.Err()
	case <-delay.C:
		return llm.TurnResult{Output: json.RawMessage(`{"kind":"ask","title":"Record observation","instruction":"Describe the symptom.","safety":[],"citations":[],"hypotheses":[]}`),
			Usage: llm.TurnUsage{Model: "load-fixture", InputTokens: 10, OutputTokens: 15, LatencyMS: 200}}, nil
	}
}
