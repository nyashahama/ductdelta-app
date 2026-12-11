package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"time"

	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/store"
)

func parseOffboardingExport(args []string, stderr io.Writer, getenv func(string) string) (operation, error) {
	if len(args) == 0 {
		return nil, badUsage
	}
	command := args[0]
	fs := flag.NewFlagSet("offboarding-export "+command, flag.ContinueOnError)
	fs.SetOutput(stderr)
	rawTenant := fs.String("tenant-id", "", "tenant UUID")
	confirm := fs.String("confirm", "", "exact tenant name")
	request := fs.String("request-ref", "", "opaque reference to the verified signed request")
	var rawExport, output string
	var receipt store.OffboardingDisposition
	switch command {
	case "prepare":
	case "download":
		fs.StringVar(&rawExport, "export-id", "", "final export UUID")
		fs.StringVar(&output, "output", "", "new archive file in a private directory")
	case "record":
		fs.StringVar(&receipt.Kind, "disposition", "", "delivered or declined")
		fs.StringVar(&receipt.EvidenceRef, "evidence-ref", "", "opaque reference to documented delivery or owner decline")
		fs.StringVar(&rawExport, "export-id", "", "delivered final export UUID")
		fs.StringVar(&receipt.SHA256, "sha256", "", "delivered archive digest")
	default:
		return nil, badUsage
	}
	if err := fs.Parse(args[1:]); err != nil {
		return nil, err
	}
	tenant, err := domain.ParseTenantID(*rawTenant)
	if err != nil || *confirm == "" || *request == "" || fs.NArg() != 0 {
		return nil, badUsage
	}
	if rawExport != "" {
		receipt.ExportID, err = domain.ParseExportID(rawExport)
		if err != nil {
			return nil, badUsage
		}
	}
	switch command {
	case "prepare":
		return func(ctx context.Context, dsn string, out io.Writer) error {
			record, err := store.PrepareOffboardingExport(ctx, dsn, tenant, *confirm, *request)
			if err == nil {
				_, err = fmt.Fprintln(out, record.ID.String(), record.Status)
			}
			return err
		}, nil
	case "download":
		if receipt.ExportID.IsZero() || output == "" {
			return nil, badUsage
		}
		return func(ctx context.Context, dsn string, out io.Writer) error {
			objects, err := offboardObjects(getenv, &http.Client{Timeout: 30 * time.Minute})
			if err != nil {
				return err
			}
			digest, err := writeOffboardingArchive(output, func(file io.Writer) (string, error) {
				return store.DownloadOffboardingExport(ctx, dsn, tenant, *confirm, *request, receipt.ExportID, file, objects.Get)
			})
			if err == nil {
				_, err = fmt.Fprintln(out, digest)
			}
			return err
		}, nil
	default:
		return func(ctx context.Context, dsn string, _ io.Writer) error {
			return store.RecordOffboardingDisposition(ctx, dsn, tenant, *confirm, *request, receipt)
		}, nil
	}
}

func writeOffboardingArchive(path string, download func(io.Writer) (string, error)) (string, error) {
	if _, err := os.Lstat(path); !errors.Is(err, os.ErrNotExist) {
		if err == nil {
			return "", fmt.Errorf("output %q already exists", path)
		}
		return "", err
	}
	temp, err := os.CreateTemp(filepath.Dir(path), ".offboarding-export-*")
	if err != nil {
		return "", err
	}
	defer func() {
		_ = temp.Close()
		_ = os.Remove(temp.Name())
	}()
	digest, err := download(temp)
	if err != nil {
		return "", err
	}
	if err := temp.Sync(); err != nil {
		return "", err
	}
	if err := temp.Close(); err != nil {
		return "", err
	}
	// Publish the complete private file without overwriting an existing path.
	if err := os.Link(temp.Name(), path); err != nil {
		return "", err
	}
	return digest, nil
}
