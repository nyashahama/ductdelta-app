// Command loadtest seeds and probes a disposable database or serves synthetic providers.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"net"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/store"
	"github.com/nyashahama/ductdelta-app/internal/store/loadseed"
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
		return errors.New("usage: loadtest seed|migrate|prepare-replay|probe|providers [flags]")
	}
	flags := flag.NewFlagSet(args[0], flag.ContinueOnError)
	root := flags.String("run-dir", "", "disposable run directory")
	profile := flags.String("profile", "smoke", "seed dataset profile")
	listen := flags.String("listen", "127.0.0.1:18391", "synthetic provider loopback address")
	if err := flags.Parse(args[1:]); err != nil {
		return err
	}
	path := *root + "/fixture.json"
	switch args[0] {
	case "prepare-replay":
		return loadseed.PrepareReplay(ctx, os.Getenv("DD_LOAD_OWNER_DSN"), *root)
	case "migrate":
		dsn := os.Getenv("DD_LOAD_OWNER_DSN")
		if err := loadseed.CheckOwnerDSN(ctx, dsn, *root); err != nil {
			return err
		}
		if err := store.MigrateUp(ctx, dsn); err != nil {
			return err
		}
		added, err := store.BackfillSearchVectors(ctx, dsn, nil, 2000)
		if errors.Is(err, domain.ErrDegraded) {
			fmt.Fprintln(os.Stderr, err)
			return nil // This pgvector version uses full precision for every page.
		}
		if err == nil {
			fmt.Fprintf(os.Stderr, "%d missing search projections built\n", added)
		}
		return err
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
	case "probe":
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
	case "providers":
		server := &http.Server{Handler: providerMux(), ReadHeaderTimeout: 5 * time.Second}
		return serve(ctx, server, *listen)
	default:
		return errors.New("usage: loadtest seed|migrate|prepare-replay|probe|providers [flags]")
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
