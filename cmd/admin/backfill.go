package main

import (
	"context"
	"flag"
	"fmt"
	"io"

	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/store"
)

func backfillCommand(name string, fs *flag.FlagSet, parseFlags func() error) (operation, error) {
	batch := fs.Int("batch", 200, "records per committed batch (1 to 2000)")
	var tenant string
	var version int
	if name != "rebuild-session-states" {
		fs.StringVar(&tenant, "tenant-id", "", "optional tenant UUID")
	} else {
		fs.IntVar(&version, "state-version", domain.StateVersion, "target reducer version")
	}
	if err := parseFlags(); err != nil {
		return nil, err
	}
	if *batch < 1 || *batch > 2000 {
		return nil, badUsage
	}
	if name != "rebuild-session-states" {
		var id *domain.TenantID
		if tenant != "" {
			v, err := domain.ParseTenantID(tenant)
			if err != nil {
				return nil, badUsage
			}
			id = &v
		}
		backfill, result := store.BackfillEmbeddings, "eligible pages checked"
		if name == "backfill-search-vectors" {
			backfill, result = store.BackfillSearchVectors, "search projections inserted"
		}
		return func(ctx context.Context, dsn string, out io.Writer) error {
			n, err := backfill(ctx, dsn, id, *batch)
			if err == nil {
				_, err = fmt.Fprintf(out, "%d %s\n", n, result)
			}
			return err
		}, nil
	}
	if version != domain.StateVersion {
		return nil, badUsage
	}
	return func(ctx context.Context, dsn string, out io.Writer) error {
		n, err := store.RebuildSessionStates(ctx, dsn, version, *batch)
		if err == nil {
			_, err = fmt.Fprintf(out, "%d session states rebuilt\n", n)
		}
		return err
	}, nil
}
