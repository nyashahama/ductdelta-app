package main

import (
	"context"
	"flag"
	"fmt"
	"io"
	"time"

	"github.com/nyashahama/ductdelta-app/internal/store"
)

func parseStorageUsage(args []string, stderr io.Writer) (operation, error) {
	fs := flag.NewFlagSet("record-storage-usage", flag.ContinueOnError)
	fs.SetOutput(stderr)
	percent := fs.String("used-percent", "", "actual managed database volume usage percentage")
	observedAt := fs.String("observed-at", "", "provider observation time in RFC3339")
	if err := fs.Parse(args); err != nil {
		return nil, err
	}
	observed, err := time.Parse(time.RFC3339, *observedAt)
	if err != nil || *percent == "" || fs.NArg() != 0 {
		return nil, fmt.Errorf("%w: provide --used-percent and --observed-at (RFC3339)", badUsage)
	}
	return func(ctx context.Context, dsn string, out io.Writer) error {
		if err := store.RecordStorageUsage(ctx, dsn, *percent, observed); err != nil {
			return err
		}
		_, err := fmt.Fprintf(out, "Recorded %s%% managed storage usage at %s.\n", *percent, observed.UTC().Format(time.RFC3339))
		return err
	}, nil
}
