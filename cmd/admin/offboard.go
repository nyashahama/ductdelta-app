package main

import (
	"context"
	"flag"
	"io"
	"net/http"

	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/providers/blob"
	"github.com/nyashahama/ductdelta-app/internal/store"
)

func parseOffboard(args []string, stderr io.Writer, getenv func(string) string) (operation, error) {
	fs := flag.NewFlagSet("offboard-tenant", flag.ContinueOnError)
	fs.SetOutput(stderr)
	raw := fs.String("tenant-id", "", "tenant UUID")
	confirm := fs.String("confirm", "", "exact tenant name")
	if err := fs.Parse(args); err != nil {
		return nil, err
	}
	id, err := domain.ParseTenantID(*raw)
	if err != nil || *confirm == "" || fs.NArg() != 0 {
		return nil, badUsage
	}
	return func(ctx context.Context, dsn string, _ io.Writer) error {
		objects, err := offboardObjects(getenv, nil)
		if err != nil {
			return err
		}
		return store.FinalizeTenantOffboarding(ctx, dsn, id, *confirm, objects)
	}, nil
}

func offboardObjects(getenv func(string) string, client *http.Client) (*blob.S3, error) {
	return blob.NewS3(blob.S3Config{
		Endpoint: getenv("BLOB_ENDPOINT"), Region: getenv("BLOB_REGION"), Bucket: getenv("BLOB_BUCKET"),
		AccessKey: getenv("BLOB_ACCESS_KEY"), SecretKey: getenv("BLOB_SECRET_KEY"), HTTPClient: client,
	})
}
