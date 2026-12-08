// Command admin runs operator commands outside the HTTP server.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"os/signal"
	"regexp"
	"strings"
	"syscall"
	"time"
	"unicode/utf8"

	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/config"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/store"
)

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	code := execute(ctx, os.Args[1:], os.Getenv, os.Stdout, os.Stderr)
	stop()
	os.Exit(code)
}

var badUsage = errors.New("invalid arguments")
var budgetPattern = regexp.MustCompile(`^(0|[1-9][0-9]{0,7})(\.[0-9]{1,2})?$`)

type operation func(ctx context.Context, dsn string, stdout io.Writer) error

func execute(ctx context.Context, args []string, getenv func(string) string, stdout, stderr io.Writer) int {
	if len(args) > 0 && args[0] == "archive-originals" {
		return archiveOriginals(ctx, args[1:], getenv, stdout, stderr)
	}
	var op operation
	var err error
	switch {
	case len(args) > 0 && args[0] == "offboard-tenant":
		op, err = parseOffboard(args[1:], stderr, getenv)
	case len(args) > 0 && args[0] == "offboarding-export":
		op, err = parseOffboardingExport(args[1:], stderr, getenv)
	default:
		op, err = parse(args, stderr)
	}
	if err != nil {
		fmt.Fprintln(stderr, err)
		return 2
	}
	c, err := config.Load(config.Admin, getenv)
	if err == nil {
		err = op(ctx, c.DatabaseOwnerURL, stdout)
	}
	if err != nil {
		fmt.Fprintln(stderr, err)
		return 1
	}
	return 0
}

func parse(args []string, stderr io.Writer) (operation, error) {
	if len(args) == 0 {
		return nil, fmt.Errorf("%w: specify an admin command", badUsage)
	}
	fs := flag.NewFlagSet(args[0], flag.ContinueOnError)
	fs.SetOutput(stderr)
	parseFlags := func() error {
		if err := fs.Parse(args[1:]); err != nil {
			return err
		}
		if fs.NArg() != 0 {
			return badUsage
		}
		return nil
	}
	switch args[0] {
	case "record-storage-usage":
		return parseStorageUsage(args[1:], stderr)
	case "email-delivery":
		return parseEmailDelivery(args[1:], stderr)
	case "migrate":
		if len(args) != 2 {
			return nil, badUsage
		}
		switch args[1] {
		case "up":
			return func(ctx context.Context, dsn string, _ io.Writer) error { return store.MigrateUp(ctx, dsn) }, nil
		case "status":
			return func(ctx context.Context, dsn string, out io.Writer) error {
				ms, err := store.MigrationStatus(ctx, dsn)
				if err != nil {
					return err
				}
				for _, m := range ms {
					state := "pending"
					if m.Applied {
						state = "applied"
					}
					if _, err := fmt.Fprintf(out, "%s\t%d\t%s\n", m.Source, m.Version, state); err != nil {
						return err
					}
				}
				return nil
			}, nil
		}
	case "backfill-embeddings", "backfill-search-vectors", "rebuild-session-states":
		return backfillCommand(args[0], fs, parseFlags)
	case "provision-tenant":
		var in store.TenantSetup
		fs.StringVar(&in.Name, "name", "", "company name")
		fs.StringVar(&in.TimeZone, "tz", "UTC", "IANA time zone")
		fs.StringVar(&in.Units, "units", "imperial", "metric or imperial")
		fs.StringVar(&in.Budget, "budget", "50", "daily budget in USD")
		fs.StringVar(&in.AdminName, "admin-name", "", "initial administrator name")
		fs.StringVar(&in.AdminEmail, "admin-email", "", "initial administrator email")
		if err := parseFlags(); err != nil {
			return nil, err
		}
		in.Name = strings.TrimSpace(in.Name)
		in.AdminName = strings.TrimSpace(in.AdminName)
		email, valid := auth.NormalizeEmail(in.AdminEmail)
		in.AdminEmail = email
		if _, err := time.LoadLocation(in.TimeZone); err != nil || in.TimeZone == "" || in.TimeZone == "Local" {
			return nil, errors.New("invalid tenant time zone")
		}
		if !valid || in.Name == "" || utf8.RuneCountInString(in.Name) > 200 || in.AdminName == "" || utf8.RuneCountInString(in.AdminName) > 200 || !budgetPattern.MatchString(in.Budget) || (in.Units != "imperial" && in.Units != "metric") {
			return nil, errors.New("provide a valid tenant name, admin name and email, units and budget")
		}
		return func(ctx context.Context, dsn string, out io.Writer) error {
			id, err := store.ProvisionTenant(ctx, dsn, in)
			if err == nil {
				_, err = fmt.Fprintln(out, id.String())
			}
			return err
		}, nil
	case "mark-offboarding":
		raw := fs.String("tenant-id", "", "tenant UUID")
		confirm := fs.String("confirm", "", "exact tenant name")
		request := fs.String("request-ref", "", "opaque reference to the verified signed request")
		if err := parseFlags(); err != nil {
			return nil, err
		}
		id, err := domain.ParseTenantID(*raw)
		if err != nil || *confirm == "" || *request == "" {
			return nil, badUsage
		}
		return func(ctx context.Context, dsn string, _ io.Writer) error {
			return store.MarkOffboarding(ctx, dsn, id, *confirm, *request)
		}, nil
	case "seed-catalogue":
		path := fs.String("file", "scripts/seed-catalogue.json", "OEM catalogue JSON")
		if err := parseFlags(); err != nil {
			return nil, err
		}
		return func(ctx context.Context, dsn string, _ io.Writer) error {
			// #nosec G304 -- operator-selected catalogue file on the local filesystem.
			f, err := os.Open(*path)
			if err != nil {
				return err
			}
			defer func() { _ = f.Close() }()
			var entries []store.CatalogueEntry
			d := json.NewDecoder(f)
			d.DisallowUnknownFields()
			if err := d.Decode(&entries); err != nil {
				return err
			}
			if err := d.Decode(new(any)); !errors.Is(err, io.EOF) {
				return errors.New("unexpected data after catalogue")
			}
			for i, e := range entries {
				if _, err := regexp.Compile(e.Pattern); err != nil || !strings.HasPrefix(e.Pattern, "^") || !strings.HasSuffix(e.Pattern, "$") || strings.TrimSpace(e.Manufacturer) == "" || strings.TrimSpace(e.Family) == "" {
					return fmt.Errorf("invalid catalogue entry %d", i+1)
				}
			}
			return store.SeedCatalogue(ctx, dsn, entries)
		}, nil
	}
	return nil, fmt.Errorf("%w: unknown command", badUsage)
}
