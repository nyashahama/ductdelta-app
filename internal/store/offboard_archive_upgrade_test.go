package store_test

import (
	"errors"
	"strings"
	"testing"

	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/store"
	"github.com/nyashahama/ductdelta-app/internal/testkit"
)

func TestLegacyFinalExportsNeedProducerEvidence(t *testing.T) {
	ctx := t.Context()
	pg := testkit.StartPostgres(t)
	if _, err := testMigrationProvider(t, pg.OwnerDSN).UpTo(ctx, 89); err != nil {
		t.Fatal(err)
	}
	db := connectOwner(t, ctx, pg.OwnerDSN)
	type oldExport struct {
		tenant domain.TenantID
		export domain.ExportID
	}
	const name = "Synthetic handoff"
	const request = "legacy-request"
	hash := strings.Repeat("a", 64)
	cases := make(map[string]oldExport)
	for _, state := range []string{"ready", "downloaded", "delivered", "declined", "finalized"} {
		id, user, export := uuidText(t, ctx, db), uuidText(t, ctx, db), uuidText(t, ctx, db)
		tid, _ := domain.ParseTenantID(id)
		eid, _ := domain.ParseExportID(export)
		cases[state] = oldExport{tid, eid}
		runSQL(t, ctx, db, "INSERT INTO tenants(id,name,status) VALUES ($1,$2,'offboarding')", id, name)
		runSQL(t, ctx, db, "INSERT INTO users(id,tenant_id,name,email,role) VALUES ($1,$2,'Owner',$3,'admin')", user, id, user+"@example.test")
		runSQL(t, ctx, db, `INSERT INTO exports(id,tenant_id,requested_by,final_offboarding,status,archive_key,expires_at)
			VALUES ($1,$2,$3,true,'ready',$4,now()+interval '7 days')`, export, id, user, "t/"+id+"/exports/"+export+".tar.gz")
		runSQL(t, ctx, db, "INSERT INTO offboarding_receipts(tenant_id,request_ref,export_id) VALUES ($1,$2,$3)", id, request, export)
		switch state {
		case "downloaded", "delivered", "finalized":
			runSQL(t, ctx, db, "UPDATE offboarding_receipts SET archive_sha256=$2,downloaded_at=now() WHERE tenant_id=$1", id, hash)
		}
		switch state {
		case "delivered", "finalized":
			runSQL(t, ctx, db, "UPDATE offboarding_receipts SET disposition='delivered',recorded_at=now(),recorded_by=session_user,evidence_ref='old-delivery' WHERE tenant_id=$1", id)
		case "declined":
			runSQL(t, ctx, db, "UPDATE offboarding_receipts SET disposition='declined',recorded_at=now(),recorded_by=session_user,evidence_ref='old-decline' WHERE tenant_id=$1", id)
		}
		if state == "finalized" {
			runSQL(t, ctx, db, "SELECT public.delete_tenant($1)", id)
		}
	}
	if err := store.MigrateUp(ctx, pg.OwnerDSN); err != nil {
		t.Fatal(err)
	}
	old := cases["delivered"]
	purger := &offboardPurger{}
	if err := store.FinalizeTenantOffboarding(ctx, pg.OwnerDSN, old.tenant, name, purger); err == nil || purger.tenant != "" {
		t.Fatal("an unverified historical delivery authorized object deletion")
	}
	if _, err := db.Exec(ctx, "SELECT public.delete_tenant($1)", old.tenant.String()); err == nil {
		t.Fatal("the prior delivery authorized deletion through the owner SQL function")
	}
	var evidence, savedHash string
	var actionable bool
	if err := db.QueryRow(ctx, `SELECT legacy_handoff->>'evidence_ref',legacy_handoff->>'archive_sha256',
		disposition IS NOT NULL FROM offboarding_receipts WHERE tenant_id=$1`, old.tenant.String()).Scan(&evidence, &savedHash, &actionable); err != nil || evidence != "old-delivery" || savedHash != hash || actionable {
		t.Fatalf("legacy delivery evidence=%q hash retained=%t actionable=%t: %v", evidence, savedHash == hash, actionable, err)
	}
	for _, state := range []string{"ready", "downloaded", "delivered"} {
		record := cases[state]
		delivery := store.OffboardingDisposition{Kind: "delivered", EvidenceRef: "old-delivery", ExportID: record.export, SHA256: hash}
		if err := store.RecordOffboardingDisposition(ctx, pg.OwnerDSN, record.tenant, name, request, delivery); !errors.Is(err, domain.ErrConflict) {
			t.Fatalf("%s historical download authorized a new delivery: %v", state, err)
		}
		fresh, err := store.PrepareOffboardingExport(ctx, pg.OwnerDSN, record.tenant, name, request)
		if err != nil || fresh.Status != "queued" || fresh.ID == record.export {
			t.Fatalf("%s failed to reissue the archive: %+v %v", state, fresh, err)
		}
		// An older owner binary only writes a hash learned from the download.
		if _, err := db.Exec(ctx, `UPDATE offboarding_receipts SET export_id=$2,archive_sha256=$3,downloaded_at=now()
			WHERE tenant_id=$1`, record.tenant.String(), record.export.String(), hash); err == nil {
			t.Fatal("legacy download wrote an unverified receipt")
		}
	}
	if _, err := db.Exec(ctx, "UPDATE exports SET archive_sha256=decode($2,'hex') WHERE id=$1", old.export.String(), hash); err == nil {
		t.Fatal("attached a digest retrospectively to a previously ready export")
	}
	ready := cases["ready"]
	fresh, err := store.PrepareOffboardingExport(ctx, pg.OwnerDSN, ready.tenant, name, request)
	if err != nil {
		t.Fatal(err)
	}
	runSQL(t, ctx, db, "UPDATE exports SET status='running' WHERE id=$1", fresh.ID.String())
	if _, err := db.Exec(ctx, `UPDATE exports SET status='ready',archive_key=$2,expires_at=now()+interval '7 days' WHERE id=$1`,
		fresh.ID.String(), "t/"+ready.tenant.String()+"/exports/"+fresh.ID.String()+".tar.gz"); err == nil {
		t.Fatal("a previous worker published a new final export without a digest")
	}
	if err := store.FinalizeTenantOffboarding(ctx, pg.OwnerDSN, cases["declined"].tenant, name, purger); err != nil {
		t.Fatalf("documented legacy decline: %v", err)
	}
	if err := db.QueryRow(ctx, `SELECT finalized_at IS NOT NULL AND disposition='delivered' AND evidence_ref='old-delivery'
		AND archive_sha256=$2 AND legacy_handoff IS NULL FROM offboarding_receipts WHERE tenant_id=$1`,
		cases["finalized"].tenant.String(), hash).Scan(&actionable); err != nil || !actionable {
		t.Fatalf("historical finalized receipt changed: %v", err)
	}
}
