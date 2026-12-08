package main

import (
	"context"
	"flag"
	"fmt"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/store"
	"io"
)

func backfillCommand(name string, fs *flag.FlagSet, parseFlags func() error) (operation, error) {
	batch := fs.Int("batch", 200, "records per committed batch (1 to 2000)")
	var tenant string
	var version int
	if name == "backfill-embeddings" {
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
	if name == "backfill-embeddings" {
		var id *domain.TenantID
		if tenant != "" {
			v, err := domain.ParseTenantID(tenant)
			if err != nil {
				return nil, badUsage
			}
			id = &v
		}
		return func(ctx context.Context, dsn string, out io.Writer) error {
			n, err := store.BackfillEmbeddings(ctx, dsn, id, *batch)
			if err == nil {
				_, err = fmt.Fprintf(out, "%d eligible pages checked\n", n)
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
