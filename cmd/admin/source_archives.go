package main

import (
	"context"
	"flag"
	"fmt"
	"io"

	"github.com/nyashahama/ductdelta-app/internal/app"
	"github.com/nyashahama/ductdelta-app/internal/providers/blob"
	"github.com/nyashahama/ductdelta-app/internal/store"
)

func archiveOriginals(ctx context.Context, args []string, getenv func(string) string, stdout, stderr io.Writer) int {
	flags := flag.NewFlagSet("archive-originals", flag.ContinueOnError)
	flags.SetOutput(stderr)
	limit := flags.Int("limit", 20, "maximum number of pending originals to copy (1–100)")
	legacy := flags.Bool("verify-legacy-photos", false, "validate historic photos with no recorded SHA-256 and record their observed digest")
	if err := flags.Parse(args); err != nil || flags.NArg() != 0 || *limit < 1 || *limit > 100 {
		_, _ = fmt.Fprintln(stderr, badUsage)
		return 2
	}
	settings := func(prefix string) blob.S3Config {
		return blob.S3Config{Endpoint: getenv(prefix + "_ENDPOINT"), Region: getenv(prefix + "_REGION"),
			Bucket: getenv(prefix + "_BUCKET"), AccessKey: getenv(prefix + "_ACCESS_KEY"), SecretKey: getenv(prefix + "_SECRET_KEY")}
	}
	var verifyLegacy func(string, io.Reader) error
	if *legacy {
		verifyLegacy = app.VerifyLegacyArchivePhoto
	}
	operator, err := blob.NewOriginalArchiver(settings("ARCHIVE_SOURCE"), settings("ARCHIVE_DESTINATION"), verifyLegacy)
	var verified int
	if err == nil {
		verified, err = store.ArchiveOriginals(ctx, getenv("ARCHIVE_DATABASE_URL"), *limit, operator.Copy)
	}
	_, _ = fmt.Fprintf(stdout, "verified=%d\n", verified)
	if err != nil {
		_, _ = fmt.Fprintln(stderr, err)
		return 1
	}
	return 0
}
