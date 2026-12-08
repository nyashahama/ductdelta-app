package main

import (
	"bytes"
	"context"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/nyashahama/ductdelta-app/internal/testkit"
)

func TestAdminProvisionAtomicAndMigrations(t *testing.T) {
	pg := testkit.StartPostgres(t)
	ctx := t.Context()
	run := func(want int, args ...string) string {
		t.Helper()
		var out, diag bytes.Buffer
		result := execute(ctx, args, func(k string) string {
			if k == "DATABASE_OWNER_URL" {
				return pg.OwnerDSN
			}
			return ""
		}, &out, &diag)
		if result != want {
			t.Fatalf("%v returned %d instead of %d: %s", args, result, want, diag.String())
		}
		return out.String()
	}
	run(2, "migrate", "downgrade")
	if out := run(0, "migrate", "status"); !strings.Contains(out, "pending") {
		t.Fatal(out)
	}
	run(0, "migrate", "up")
	run(2, "backfill-search-vectors", "--batch=0")
	run(2, "backfill-search-vectors", "--tenant-id=malformed")
	if out := run(0, "backfill-search-vectors", "--batch=1"); out != "0 search projections inserted\n" {
		t.Fatal(out)
	}
	run(2, "record-storage-usage", "--used-percent=90", "--observed-at=bad")
	run(1, "record-storage-usage", "--used-percent=100.01", "--observed-at=2020-01-01T00:00:00Z")
	if out := run(0, "record-storage-usage", "--used-percent=90.25", "--observed-at=2020-01-01T00:00:00Z"); !strings.Contains(out, "90.25%") {
		t.Fatal(out)
	}
	run(1, "record-storage-usage", "--used-percent=82", "--observed-at=2019-01-01T00:00:00Z")
	if out := run(0, "migrate", "status"); strings.Contains(out, "pending") || !strings.Contains(out, "river") {
		t.Fatal(out)
	}
	args := []string{"provision-tenant", "--name=Example Cooling", "--admin-name=First Admin", "--admin-email=first@example.test", "--tz=Africa/Johannesburg", "--units=metric"}
	run(2, append(append([]string{}, args...), "--budget=NaN")...)
	id := strings.TrimSpace(run(0, args...))
	run(1, args...)
	db, err := pgx.Connect(ctx, pg.OwnerDSN)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = db.Close(context.Background()) }()
	var count int
	for _, q := range []string{"SELECT count(*) FROM tenants", "SELECT count(*) FROM users WHERE active AND role='admin'", "SELECT count(*) FROM river.river_job WHERE kind='send_email' AND queue='urgent' AND args->>'to'='first@example.test'"} {
		if err := db.QueryRow(ctx, q).Scan(&count); err != nil || count != 1 {
			t.Fatalf("%s: count=%d error=%v", q, count, err)
		}
	}
	run(2, "mark-offboarding", "--tenant-id="+id, "--confirm=Example Cooling")
	run(1, "mark-offboarding", "--tenant-id="+id, "--confirm=Other", "--request-ref=case-1")
	run(0, "mark-offboarding", "--tenant-id="+id, "--confirm=Example Cooling", "--request-ref=case-1")
	run(1, "mark-offboarding", "--tenant-id="+id, "--confirm=Example Cooling", "--request-ref=other-case")
	var status string
	if err := db.QueryRow(ctx, "SELECT status FROM tenants WHERE id=$1", id).Scan(&status); err != nil || status != "offboarding" {
		t.Fatal(status, err)
	}
}

func TestCatalogueSeedIsAdditive(t *testing.T) {
	pg := testkit.StartPostgres(t)
	ctx := t.Context()
	call := func(args ...string) {
		t.Helper()
		var diag bytes.Buffer
		if n := execute(ctx, args, func(k string) string {
			if k == "DATABASE_OWNER_URL" {
				return pg.OwnerDSN
			}
			return ""
		}, &bytes.Buffer{}, &diag); n != 0 {
			t.Fatal(n, diag.String())
		}
	}
	call("migrate", "up")
	for range 2 {
		call("seed-catalogue", "--file=../../scripts/seed-catalogue.json")
	}
	db, err := pgx.Connect(ctx, pg.OwnerDSN)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = db.Close(context.Background()) }()
	var count int
	if err := db.QueryRow(ctx, "SELECT count(*) FROM equipment_models").Scan(&count); err != nil || count != 14 {
		t.Fatal(count, err)
	}
	var family string
	if err := db.QueryRow(ctx, "SELECT family FROM equipment_models WHERE '48TCX-123' ~ model_pattern").Scan(&family); err != nil || family != "48TC" {
		t.Fatal(family, err)
	}
}
