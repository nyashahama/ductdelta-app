package store_test

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"testing"

	"github.com/nyashahama/ductdelta-app/internal/app"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/store"
	"github.com/nyashahama/ductdelta-app/internal/testkit"
	"github.com/riverqueue/river"
)

func TestTenantExportRejectsChangedSources(t *testing.T) {
	ctx := t.Context()
	cluster := testkit.StartPostgres(t)
	if err := store.MigrateUp(ctx, cluster.OwnerDSN); err != nil {
		t.Fatal(err)
	}
	owner := connectOwner(t, ctx, cluster.OwnerDSN)
	pool, err := store.OpenPool(ctx, cluster.AppDSN, 0, 4)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	queue, err := store.NewJobClient(pool, &river.Config{})
	if err != nil {
		t.Fatal(err)
	}
	repo := store.NewTenantData(pool, queue)

	manual := []byte("%PDF-1.7\nSynthetic manual A\n")
	photo, audio := archiveMediaFixture(t)
	const tenantName = "Synthetic export tenant"
	const caseRef = "export-integrity-request"
	for _, tc := range []struct {
		name, kind, mime           string
		original, altered          []byte
		offboarding, changedDigest bool
	}{
		{"same-size manual during final offboarding", "manual", "application/pdf", manual,
			bytes.ReplaceAll(manual, []byte("manual A"), []byte("manual B")), true, false},
		{"longer manual", "manual", "application/pdf", manual, append(bytes.Clone(manual), '!'), false, false},
		{"manual records disagree", "manual", "application/pdf", manual, manual, true, true},
		{"changed photo metadata", "photo", "image/jpeg", photo,
			bytes.ReplaceAll(photo, []byte("PRIVATE_GPS"), []byte("ALTERED_GPS")), false, false},
		{"changed audio metadata", "audio", "audio/wav", audio,
			bytes.ReplaceAll(audio, []byte("PRIVATE_GPS"), []byte("ALTERED_GPS")), false, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			tenant, user, document := uuidText(t, ctx, owner), uuidText(t, ctx, owner), uuidText(t, ctx, owner)
			runSQL(t, ctx, owner, "INSERT INTO tenants(id,name) VALUES ($1,$2)", tenant, tenantName)
			runSQL(t, ctx, owner, "INSERT INTO users(id,tenant_id,name,email,role) VALUES ($1,$2,'Synthetic admin',$3,'admin')", user, tenant, "export-"+user+"@example.test")
			key := "t/" + tenant + "/uploads/" + uuidText(t, ctx, owner)
			digest := sha256.Sum256(tc.original)
			uploadDigest := digest
			if tc.changedDigest {
				uploadDigest[0] ^= 1
			}
			runSQL(t, ctx, owner, `INSERT INTO uploads(key,tenant_id,kind,content_type,bytes,sha256,uploaded_by,referenced_at)
				VALUES($1,$2,$3,$4,$5,$6,$7,now())`, key, tenant, tc.kind, tc.mime, len(tc.original), uploadDigest[:], user)
			if tc.kind == "manual" {
				runSQL(t, ctx, owner, `INSERT INTO documents(id,tenant_id,title,kind,blob_key,sha256,uploaded_by)
					VALUES($1,$2,'Synthetic manual','service',$3,$4,$5)`, document, tenant, key, digest[:], user)
			}
			objects := &tenantDataObjects{data: map[string]dataObject{key: {mime: tc.mime, data: tc.altered}}}
			tenantID, _ := domain.ParseTenantID(tenant)
			userID, _ := domain.ParseUserID(user)
			var row domain.ExportRecord
			var requestErr error
			if tc.offboarding {
				if err := store.MarkOffboarding(ctx, cluster.OwnerDSN, tenantID, tenantName, caseRef); err != nil {
					t.Fatal(err)
				}
				row, requestErr = store.PrepareOffboardingExport(ctx, cluster.OwnerDSN, tenantID, tenantName, caseRef)
			} else {
				id, _ := domain.ParseExportID(uuidText(t, ctx, owner))
				row, _, requestErr = app.NewTenantData(repo, objects).CreateExport(ctx, auth.Principal{TenantID: tenantID, UserID: userID, Role: auth.Admin}, id, "export-integrity")
			}
			if requestErr != nil || row.Status != "queued" {
				t.Fatalf("create export = %+v, %v", row, requestErr)
			}
			job := domain.ExportJob{TenantID: tenantID, ExportID: row.ID}
			keyForArchive := "t/" + tenant + "/exports/" + row.ID.String() + ".tar.gz"
			worker := app.NewTenantDataWorker(repo, objects)
			checkState := func(want string, wantArchive bool, wantEmails int) {
				t.Helper()
				var state string
				var hasArchive bool
				var emails int
				if err := owner.QueryRow(ctx, `SELECT status, archive_key IS NOT NULL, (SELECT count(*) FROM river.river_job
					WHERE kind='send_email' AND args->>'idempotency_key' = 'export_ready/' || $1::text)
					FROM exports WHERE id=$1::text::uuid`, row.ID.String()).Scan(&state, &hasArchive, &emails); err != nil {
					t.Fatal(err)
				}
				if published := objects.contents(keyForArchive) != nil; state != want || hasArchive != wantArchive || published != wantArchive || emails != wantEmails {
					t.Fatalf("export state=%s, row archive=%t, blob published=%t, ready emails=%d", state, hasArchive, published, emails)
				}
			}
			if err := worker.RunExport(ctx, job, false); err == nil {
				checkState("running", false, 0)
				t.Fatal("worker accepted source bytes that differ from the upload")
			}
			checkState("running", false, 0)
			if tc.offboarding {
				if _, err := store.DownloadOffboardingExport(ctx, cluster.OwnerDSN, tenantID, tenantName, caseRef, row.ID, &bytes.Buffer{}, objects.Get); err == nil {
					t.Fatal("owner could download an export after source integrity failed")
				}
			}

			if tc.changedDigest {
				runSQL(t, ctx, owner, "UPDATE uploads SET sha256=$2 WHERE key=$1", key, digest[:])
			}
			if err := objects.Put(ctx, key, tc.mime, tc.original); err != nil {
				t.Fatal(err)
			}
			if err := worker.RunExport(ctx, job, false); err != nil {
				t.Fatalf("retry with original source: %v", err)
			}
			wantEmails := 1
			if tc.offboarding {
				wantEmails = 0
			}
			checkState("ready", true, wantEmails)
			archive := objects.contents(keyForArchive)
			if tc.offboarding {
				changed := bytes.Clone(archive)
				changed[len(changed)/2] ^= 1
				for _, changed := range [][]byte{changed, archive[:len(archive)/2]} {
					if err := objects.Put(ctx, keyForArchive, "application/gzip", changed); err != nil {
						t.Fatal(err)
					}
					got, downloadErr := store.DownloadOffboardingExport(ctx, cluster.OwnerDSN, tenantID, tenantName, caseRef, row.ID, io.Discard, objects.Get)
					wrong := sha256.Sum256(changed)
					recordErr := store.RecordOffboardingDisposition(ctx, cluster.OwnerDSN, tenantID, tenantName, caseRef, store.OffboardingDisposition{
						Kind: "delivered", EvidenceRef: "synthetic-delivery", ExportID: row.ID, SHA256: hex.EncodeToString(wrong[:]),
					})
					if downloadErr == nil || got != "" || !errors.Is(recordErr, domain.ErrConflict) {
						t.Fatalf("changed final archive accepted: downloadSucceeded=%t digestReturned=%t deliveryRecorded=%t", downloadErr == nil, got != "", recordErr == nil)
					}
				}
				if err := objects.Put(ctx, keyForArchive, "application/gzip", archive); err != nil {
					t.Fatal(err)
				}
				var downloaded bytes.Buffer
				if _, err := store.DownloadOffboardingExport(ctx, cluster.OwnerDSN, tenantID, tenantName, caseRef, row.ID, &downloaded, objects.Get); err != nil || !bytes.Equal(downloaded.Bytes(), archive) {
					t.Fatalf("owner archive download after retry: %v", err)
				}
			}
			members := tenantArchive(t, archive, row.ID.String())
			if tc.kind == "manual" && !bytes.Equal(members["files/manuals/"+document+".pdf"], tc.original) {
				t.Fatalf("archive manual does not match the original: %q", members["files/manuals/"+document+".pdf"])
			}
		})
	}
}
