//go:build smoke

package store_test

import (
	"bytes"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/nyashahama/ductdelta-app/internal/app"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/store"
	"github.com/nyashahama/ductdelta-app/internal/testkit"
)

// TestRestoreFileArguments verifies the actual operator command with local input files.
func TestRestoreFileArguments(t *testing.T) {
	ctx := t.Context()
	source := testkit.StartPostgres(t)
	if err := store.MigrateUp(ctx, source.OwnerDSN); err != nil {
		t.Fatal(err)
	}
	owner := connectOwner(t, ctx, source.OwnerDSN)
	snapshot := seedServiceFixture(t, ctx, owner, "restore-row-content-sentinel")
	unreferenced := []byte("Synthetic unreferenced photo")
	purged := []byte("Synthetic purged photo")
	photo := originalPNGFixture(t)
	symptomPhoto := []byte("Synthetic acknowledged symptom photo")
	eventPhoto := []byte("Synthetic acknowledged event photo")
	orphan := []byte("Synthetic marked photo without a record")
	seedPhoto := func(suffix string, contents []byte, referenced, deleted bool) string {
		t.Helper()
		key := "t/" + snapshot.tenant + "/uploads/" + suffix
		hash := sha256.Sum256(contents)
		runSQL(t, ctx, owner, `INSERT INTO uploads(key,tenant_id,kind,content_type,bytes,sha256,uploaded_by,referenced_at,purged_at)
            VALUES ($1,$2,'photo','image/png',$3,$4,$5,CASE WHEN $6 THEN now() END,CASE WHEN $7 THEN now() END)`,
			key, snapshot.tenant, len(contents), hash[:], snapshot.user, referenced, deleted)
		return key
	}
	seedPhoto("unreferenced-object-key", unreferenced, false, false)
	purgedKey := seedPhoto("purged-object-key", purged, true, true)
	// Exercise the normal photo upload and attachment without a client digest.
	pool, err := store.OpenPool(ctx, source.AppDSN, 0, 4)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	objects := sessionPhotos{&libraryObjects{data: map[string][]byte{}}}
	library := app.NewLibrary(store.NewLibraryStore(pool, nil), objects)
	tenantID, _ := domain.ParseTenantID(snapshot.tenant)
	userID, _ := domain.ParseUserID(snapshot.user)
	siteID, _ := domain.ParseSiteID(snapshot.site)
	assetID, _ := domain.ParseAssetID(uuidText(t, ctx, owner))
	actor := auth.Principal{TenantID: tenantID, UserID: userID, Role: auth.Tech}
	upload, err := library.Upload(ctx, actor, app.UploadRequest{Kind: "photo", ContentType: "image/png", Bytes: int64(len(photo))})
	if err != nil {
		t.Fatal(err)
	}
	photoKey := upload.Key
	if err := objects.Put(ctx, photoKey, "image/png", photo); err != nil {
		t.Fatal(err)
	}
	key := domain.UploadKey(photoKey)
	_, created, err := app.NewField(store.NewField(pool), library).CreateAsset(ctx, actor, domain.AssetInput{
		ID: assetID, SiteID: siteID, ManufacturerText: "Synthetic", ModelText: "Restore fixture", NameplatePhotoKey: &key,
	})
	if err != nil || !created {
		t.Fatalf("acknowledge uploaded nameplate photo: created=%t %v", created, err)
	}
	symptomKey := seedPhoto("symptom-photo", symptomPhoto, true, false)
	runSQL(t, ctx, owner, `UPDATE session_events SET payload=payload || jsonb_build_object('photo_keys',ARRAY[$1::text,$2::text])
        WHERE session_id=$3 AND kind='symptom'`, symptomKey, purgedKey, snapshot.session)
	eventKey := seedPhoto("event-photo", eventPhoto, true, false)
	runSQL(t, ctx, owner, `INSERT INTO session_events(id,tenant_id,session_id,seq,actor,actor_user_id,kind,payload)
        VALUES (uuidv7(),$1,$2,2,'tech',$3,'photo',jsonb_build_object('v',1,'key',$4::text))`,
		snapshot.tenant, snapshot.session, snapshot.user, eventKey)
	seedPhoto("orphan-photo", orphan, true, false)
	manual := testkit.SyntheticManual()
	hash := sha256.Sum256(manual)
	runSQL(t, ctx, owner, `UPDATE uploads SET sha256=$1,bytes=$2
        WHERE key=(SELECT blob_key FROM documents WHERE id=$3)`, hash[:], len(manual), snapshot.doc)
	runSQL(t, ctx, owner, "UPDATE documents SET sha256=$1 WHERE id=$2", hash[:], snapshot.doc)
	runSQL(t, ctx, owner, `INSERT INTO river.river_job(kind,queue,args) VALUES ('send_email','urgent',
		'{"template":"sign_in_code","to":"existing-user@example.test","vars":{"SealedCode":"preexisting-sign-in-sentinel"}}')`)
	dir := t.TempDir()
	restoreTemp := filepath.Join(dir, "private volume+")
	if err := os.Mkdir(restoreTemp, 0700); err != nil {
		t.Fatal(err)
	}
	dump := filepath.Join(dir, "local backup.dump")
	counts := filepath.Join(dir, "local counts.tsv")
	object := filepath.Join(dir, "local backup.pdf")
	write := func(t *testing.T, path string, contents []byte) {
		t.Helper()
		if err := os.WriteFile(path, contents, 0600); err != nil {
			t.Fatal(err)
		}
	}
	write(t, object, manual)
	restoreCommand(t, "pg_dump", "--format=custom", "--file", dump, "--dbname", source.OwnerDSN)
	manifest := restoreCountManifest(t, source)
	write(t, counts, manifest)
	// A later acknowledged upload can already have a backup copy while its
	// reference is absent from the earlier database snapshot.
	postSnapshot := bytes.Replace(manual, []byte("%%EOF"), []byte("% synthetic later upload\n%%EOF"), 1)
	futureHash := sha256.Sum256(postSnapshot)
	later := seedServiceFixture(t, ctx, owner, "Synthetic tenant created after snapshot")
	runSQL(t, ctx, owner, `UPDATE uploads SET sha256=$1,bytes=$2
        WHERE key=(SELECT blob_key FROM documents WHERE id=$3)`, futureHash[:], len(postSnapshot), later.doc)
	runSQL(t, ctx, owner, "UPDATE documents SET sha256=$1 WHERE id=$2", futureHash[:], later.doc)
	script, err := filepath.Abs("../../scripts/restore-drill.sh")
	if err != nil {
		t.Fatal(err)
	}
	invoke := func(t *testing.T, digest string) (string, error) {
		t.Helper()
		// #nosec G204 -- inputs are the synthetic files produced in this test.
		cmd := exec.CommandContext(ctx, script, filepath.Base(dump), filepath.Base(counts), filepath.Base(object), digest)
		cmd.Dir = dir
		cmd.Env = append(os.Environ(), "TMPDIR="+restoreTemp, "PGHOSTADDR=127.0.0.1", "PGPORT=1", "PGSERVICE=restore-drill-must-ignore",
			"DATABASE_OWNER_URL=postgres://restore-credential-sentinel@127.0.0.1:1/never-use-this-database")
		out, err := cmd.CombinedOutput()
		output := string(out)
		for _, secret := range []string{"sentinel", "existing-user@example.test", snapshot.tenant, snapshot.doc, photoKey, digest} {
			if strings.Contains(output, secret) {
				t.Fatal("supplied restore printed private backup data or credentials")
			}
		}
		return output, err
	}
	digest := fmt.Sprintf("%x", hash)
	out, err := invoke(t, digest)
	if err != nil || !strings.Contains(out, "sign_in=pass manual_read=pass session_open=pass") || !strings.Contains(out, "tables_matched=") || !strings.Contains(out, "object_sha256=pass object_upload=pass") {
		t.Fatalf("supplied restore did not finish all service checks: %v\n%s", err, out)
	}
	for _, line := range strings.Split(out, "\n") {
		if _, summary, found := strings.Cut(line, "database_restore_and_smoke="); found {
			t.Log("database_restore_and_smoke=" + summary)
		}
	}
	for _, tc := range []struct {
		name   string
		object []byte
	}{
		{"unrelated object", []byte("Synthetic object from an unrelated backup")},
		{"acknowledged after snapshot", postSnapshot},
		{"unreferenced photo", unreferenced},
		{"purged photo", purged},
		{"photo without an attachment", orphan},
	} {
		t.Run(tc.name, func(t *testing.T) {
			write(t, object, tc.object)
			digest := fmt.Sprintf("%x", sha256.Sum256(tc.object))
			out, err := invoke(t, digest)
			if err == nil || !strings.Contains(out, "object does not match a retained, acknowledged upload in the restored snapshot") || strings.Contains(out, "sign_in=pass") {
				t.Fatalf("unmatched object passed reconciliation or reached service checks: %v\n%s", err, out)
			}
		})
	}
	for _, tc := range []struct {
		name   string
		object []byte
	}{
		{"acknowledged asset photo", photo},
		{"acknowledged symptom photo", symptomPhoto},
		{"acknowledged session photo", eventPhoto},
	} {
		t.Run(tc.name, func(t *testing.T) {
			write(t, object, tc.object)
			out, err := invoke(t, fmt.Sprintf("%x", sha256.Sum256(tc.object)))
			if err != nil || !strings.Contains(out, "object_upload=pass") || !strings.Contains(out, "sign_in=pass") {
				t.Fatalf("acknowledged photo did not reconcile: %v\n%s", err, out)
			}
		})
	}
	write(t, object, manual)
	out, err = invoke(t, strings.Repeat("0", 64))
	if err == nil || !strings.Contains(out, "object digest mismatch") || strings.Contains(out, "sign_in=pass") {
		t.Fatalf("invalid object digest did not fail before service checks: %v\n%s", err, out)
	}
	write(t, counts, append(manifest, []byte("public.snapshot_sentinel\t0\n")...))
	out, err = invoke(t, digest)
	if err == nil || !strings.Contains(out, "restored table counts differ") || strings.Contains(out, "sign_in=pass") || strings.Contains(out, "snapshot_sentinel") {
		t.Fatalf("mismatched count manifest reached service checks or appeared in output: %v\n%s", err, out)
	}
}

func TestSuppliedRestoreDrill(t *testing.T) {
	dump := os.Getenv("DUCTDELTA_RESTORE_DUMP")
	if dump == "" {
		t.Skip("run scripts/restore-drill.sh with the backup files")
	}
	start := time.Now()
	digest, size := verifyRestoreObject(t, os.Getenv("DUCTDELTA_RESTORE_OBJECT"), os.Getenv("DUCTDELTA_RESTORE_SHA256"))
	// #nosec G304 -- the operator supplies the local count manifest explicitly.
	expected, err := os.ReadFile(os.Getenv("DUCTDELTA_RESTORE_COUNTS"))
	if err != nil {
		t.Fatal("read restore count manifest")
	}
	ctx := t.Context()
	dest := testkit.StartRestorePostgres(t)
	databaseStart := time.Now()
	restoreArchive(t, dest, dump)
	actual := restoreCountManifest(t, dest)
	if !bytes.Equal(actual, expected) {
		t.Fatal("restored table counts differ from the snapshot manifest")
	}
	restored := connectOwner(t, ctx, dest.OwnerDSN)
	verifySnapshotUpload(t, restored, digest, size)
	if err := store.MigrateUp(ctx, dest.OwnerDSN); err != nil {
		t.Fatal("migrate the restored database to head")
	}
	fixture := seedServiceFixture(t, ctx, restored, "Synthetic restore service fixture")
	smokeRestoredServices(t, dest.AppDSN, restored, fixture)
	t.Logf("database_restore_and_smoke=%s object_and_database_exercise=%s tables_matched=%d sign_in=pass manual_read=pass session_open=pass object_sha256=pass object_upload=pass",
		time.Since(databaseStart).Round(time.Millisecond), time.Since(start).Round(time.Millisecond), bytes.Count(actual, []byte{'\n'}))
}

func verifyRestoreObject(t *testing.T, name, want string) ([]byte, int64) {
	t.Helper()
	// #nosec G304 -- the operator supplies the local recovered object explicitly.
	file, err := os.Open(name)
	if err != nil {
		t.Fatal("open recovered object")
	}
	hash := sha256.New()
	size, err := io.Copy(hash, file)
	if err := errors.Join(err, file.Close()); err != nil {
		t.Fatal("read recovered object for digest verification")
	}
	digest := hash.Sum(nil)
	if fmt.Sprintf("%x", digest) != want {
		t.Fatal("object digest mismatch")
	}
	return digest, size
}

// Verify the sample against the restored records before any migration or synthetic
// write. Use the original upload and reference columns, which predate the media
// verification and purge-retry migrations.
func verifySnapshotUpload(t *testing.T, restored rowQuerier, digest []byte, size int64) {
	t.Helper()
	var matches bool
	err := restored.QueryRow(t.Context(), `
        SELECT EXISTS (
            SELECT 1 FROM public.uploads u
            WHERE u.sha256 = $1 AND u.bytes = $2
                AND u.referenced_at IS NOT NULL AND u.purged_at IS NULL
                AND (
                    (u.kind = 'manual' AND EXISTS (
                        SELECT 1 FROM public.documents d
                        WHERE d.tenant_id = u.tenant_id AND d.blob_key = u.key AND d.sha256 = u.sha256
                    ))
                    OR (u.kind = 'photo' AND (
                        EXISTS (SELECT 1 FROM public.assets a WHERE a.tenant_id = u.tenant_id AND a.nameplate_photo_key = u.key)
                        OR EXISTS (
                            SELECT 1 FROM public.session_events e
                            WHERE e.tenant_id = u.tenant_id AND (
                                (e.kind = 'symptom' AND e.payload->'photo_keys' @> jsonb_build_array(u.key))
                                OR (e.kind = 'photo' AND e.payload->>'key' = u.key)
                            )
                        )
                    ))
                )
        )`, digest, size).Scan(&matches)
	if err != nil {
		t.Fatal("check object association in the restored snapshot")
	}
	if !matches {
		t.Fatal("object does not match a retained, acknowledged upload in the restored snapshot")
	}
}
