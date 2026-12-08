package store_test

import (
	"bytes"
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"image"
	"image/png"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/nyashahama/ductdelta-app/internal/app"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/providers/blob"
	"github.com/nyashahama/ductdelta-app/internal/store"
	"github.com/nyashahama/ductdelta-app/internal/testkit"
	"github.com/nyashahama/ductdelta-app/internal/web"
)

func TestSessionRejectsUnverifiedMedia(t *testing.T) {
	ctx := t.Context()
	cluster := testkit.StartPostgres(t)
	if err := store.MigrateUp(ctx, cluster.OwnerDSN); err != nil {
		t.Fatal(err)
	}
	pool, err := store.OpenPool(ctx, cluster.AppDSN, 0, 4)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	owner := connectOwner(t, ctx, cluster.OwnerDSN)
	tenant, user, site, asset, job := uuidText(t, ctx, owner), uuidText(t, ctx, owner), uuidText(t, ctx, owner), uuidText(t, ctx, owner), uuidText(t, ctx, owner)
	runSQL(t, ctx, owner, `INSERT INTO tenants (id,name) VALUES ($1,'Example')`, tenant)
	runSQL(t, ctx, owner, `INSERT INTO users (id,tenant_id,name,email,role) VALUES ($1,$2,'Tech','tech@example.test','tech')`, user, tenant)
	runSQL(t, ctx, owner, `INSERT INTO sites (id,tenant_id,name) VALUES ($1,$2,'Example site')`, site, tenant)
	runSQL(t, ctx, owner, `INSERT INTO assets (id,tenant_id,site_id,manufacturer_text,model_text) VALUES ($1,$2,$3,'Example maker','Example model')`, asset, tenant, site)
	runSQL(t, ctx, owner, `INSERT INTO jobs (id,tenant_id,asset_id,assigned_to,created_by) VALUES ($1,$2,$3,$4,$4)`, job, tenant, asset, user)
	picture := originalPNGFixture(t)
	key := domain.UploadKey("t/" + tenant + "/uploads/" + uuidText(t, ctx, owner))
	good := domain.UploadKey("t/" + tenant + "/uploads/" + uuidText(t, ctx, owner))
	runSQL(t, ctx, owner, `INSERT INTO uploads (key,tenant_id,kind,content_type,bytes,uploaded_by)
		VALUES ($1,$2,'photo','image/png',$4,$3),($5,$2,'photo','image/png',$4,$3)`, string(key), tenant, user, len(picture), string(good))
	tenantID, _ := domain.ParseTenantID(tenant)
	userID, _ := domain.ParseUserID(user)
	jobID, _ := domain.ParseJobID(job)
	id, _ := domain.ParseSessionID(uuidText(t, ctx, owner))
	principal := auth.Principal{TenantID: tenantID, UserID: userID, Role: auth.Tech}
	sessions := store.NewSessions(pool)
	request := store.StartSession{ID: id, JobID: jobID, Symptom: "Synthetic fault", Source: "typed", PhotoKeys: []domain.UploadKey{key}}
	if _, err := sessions.Start(ctx, principal, request); !errors.Is(err, store.ErrUploadUnverified) {
		t.Fatalf("unverified slot store error = %v", err)
	}
	objects := sessionPhotos{&libraryObjects{data: map[string][]byte{string(key): bytes.Repeat([]byte("x"), len(picture)), string(good): picture}}}
	media := app.NewLibrary(store.NewLibraryStore(pool, nil), objects)
	service := app.NewDiagnosis(sessions, nil, ctx, nil, media)
	t.Cleanup(service.Wait)
	mux := http.NewServeMux()
	web.RegisterSessions(mux, service, nil, func(*http.Request) (auth.Principal, error) { return principal, nil })
	post := func(photo domain.UploadKey, want int) {
		t.Helper()
		body := fmt.Sprintf(`{"id":%q,"job_id":%q,"symptom":"Synthetic fault","photo_keys":[%q]}`, id.String(), jobID.String(), string(photo))
		req := httptest.NewRequest(http.MethodPost, "/v1/sessions", bytes.NewBufferString(body))
		req.Header.Set("Content-Type", "application/json")
		out := httptest.NewRecorder()
		mux.ServeHTTP(out, req)
		if out.Code != want {
			t.Fatalf("session HTTP status = %d, want %d: %s", out.Code, want, out.Body)
		}
	}
	post(key, http.StatusUnprocessableEntity)
	var sessionsCount int
	if err := owner.QueryRow(ctx, "SELECT count(*) FROM sessions").Scan(&sessionsCount); err != nil || sessionsCount != 0 {
		t.Fatalf("invalid photo persisted a session: %d, %v", sessionsCount, err)
	}
	var invalidUnverified bool
	if err := owner.QueryRow(ctx, "SELECT media_verified_at IS NULL AND referenced_at IS NULL AND sha256 IS NULL FROM uploads WHERE key=$1", string(key)).Scan(&invalidUnverified); err != nil || !invalidUnverified {
		t.Fatalf("invalid photo recorded verification or a digest: %t, %v", invalidUnverified, err)
	}
	post(good, http.StatusCreated)
	service.Wait()
	origDigest := sha256.Sum256(picture)
	var retainedReference bool
	if err := owner.QueryRow(ctx, `SELECT u.media_verified_at IS NOT NULL AND u.referenced_at IS NOT NULL AND u.purged_at IS NULL
            AND u.sha256 IS NOT DISTINCT FROM $2 AND u.bytes = $3
        FROM uploads u JOIN session_events e ON e.tenant_id=u.tenant_id
            AND e.kind='symptom' AND e.payload->'photo_keys' @> jsonb_build_array(u.key)
        WHERE u.key=$1`, string(good), origDigest[:], len(picture)).Scan(&retainedReference); err != nil || !retainedReference {
		t.Fatalf("acknowledged photo has no snapshot-ready original digest: %t, %v", retainedReference, err)
	}
	if err := objects.Delete(ctx, string(good)); err != nil {
		t.Fatal(err)
	}
	post(good, http.StatusOK)
}

func originalPNGFixture(t *testing.T) []byte {
	t.Helper()
	var picture bytes.Buffer
	originalEncoding := png.Encoder{CompressionLevel: png.NoCompression}
	if err := originalEncoding.Encode(&picture, image.NewRGBA(image.Rect(0, 0, 3, 2))); err != nil {
		t.Fatal(err)
	}
	return picture.Bytes()
}

type sessionPhotos struct{ *libraryObjects }

func (s sessionPhotos) Head(ctx context.Context, key string) (blob.Object, error) {
	object, err := s.libraryObjects.Head(ctx, key)
	object.ContentType = "image/png"
	return object, err
}

func TestVerifiedAudioKeepsTheFirstAcceptedDigest(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
	defer cancel()
	cluster := testkit.StartPostgres(t)
	if err := store.MigrateUp(ctx, cluster.OwnerDSN); err != nil {
		t.Fatal(err)
	}
	pool, err := store.OpenPool(ctx, cluster.AppDSN, 0, 4)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	owner := connectOwner(t, ctx, cluster.OwnerDSN)
	a := seedServiceFixture(t, ctx, owner, "Synthetic audio owner")
	b := seedServiceFixture(t, ctx, owner, "Other tenant")
	principal := func(tenant, user string) auth.Principal {
		tid, _ := domain.ParseTenantID(tenant)
		uid, _ := domain.ParseUserID(user)
		return auth.Principal{TenantID: tid, UserID: uid, Role: auth.Tech}
	}
	actor := principal(a.tenant, a.user)
	_, source := archiveMediaFixture(t)
	replacement := bytes.Clone(source)
	replacement[len(replacement)-1] ^= 1 // Alternate valid PCM sample of equal length.
	declaredDigest := sha256.Sum256(replacement)
	sourceDigest := sha256.Sum256(source)
	makeKey := func() domain.UploadKey {
		return domain.UploadKey("t/" + a.tenant + "/uploads/" + uuidText(t, ctx, owner))
	}
	seedAudio := func(t *testing.T, key domain.UploadKey, digest []byte, alreadyVerified, purged bool) {
		t.Helper()
		runSQL(t, ctx, owner, `INSERT INTO uploads (key,tenant_id,kind,content_type,bytes,uploaded_by,sha256,media_verified_at,purged_at)
            VALUES ($1,$2,'audio','audio/wav',$3,$4,$5,CASE WHEN $6 THEN now() END,CASE WHEN $7 THEN now() END)`,
			string(key), a.tenant, len(source), a.user, digest, alreadyVerified, purged)
	}
	expectValidation := func(t *testing.T, err error) {
		t.Helper()
		var validation *domain.ValidationError
		if !errors.As(err, &validation) || len(validation.Fields) != 1 || validation.Fields[0].Field != "sha256" {
			t.Fatalf("different content did not fail digest validation: %v", err)
		}
	}
	repo := store.NewLibraryStore(pool, nil)
	t.Run("declared checksum and upload scope", func(t *testing.T) {
		key := makeKey()
		seedAudio(t, key, declaredDigest[:], false, false)
		media := app.NewLibrary(repo, audioObjects(key, source))
		_, _, _, err := media.ReadAudio(ctx, actor, key)
		expectValidation(t, err)
		otherUser := uuidText(t, ctx, owner)
		runSQL(t, ctx, owner, `INSERT INTO users(id,tenant_id,name,email,role) VALUES($1,$2,'Other User','other@example.test','tech')`, otherUser, a.tenant)
		for _, who := range []auth.Principal{principal(a.tenant, otherUser), principal(b.tenant, b.user)} {
			if _, _, _, err := media.ReadAudio(ctx, who, key); !errors.Is(err, domain.ErrNotFound) {
				t.Fatalf("out-of-scope media read = %v", err)
			}
		}
		var untouched bool
		if err := owner.QueryRow(ctx, "SELECT sha256=$2 AND media_verified_at IS NULL FROM uploads WHERE key=$1", string(key), declaredDigest[:]).Scan(&untouched); err != nil || !untouched {
			t.Fatalf("declared digest or verification marker changed: %t, %v", untouched, err)
		}
		if _, _, _, err := app.NewLibrary(repo, audioObjects(key, replacement)).ReadAudio(ctx, actor, key); err != nil {
			t.Fatalf("matching declared digest could not be verified: %v", err)
		}
	})
	t.Run("purged audio", func(t *testing.T) {
		key := makeKey()
		seedAudio(t, key, nil, true, true)
		if _, _, _, err := app.NewLibrary(repo, audioObjects(key, source)).ReadAudio(ctx, actor, key); !errors.Is(err, domain.ErrNotFound) {
			t.Fatalf("purged media read = %v", err)
		}
	})
	t.Run("legacy slot and overlapping reads", func(t *testing.T) {
		key := makeKey()
		seedAudio(t, key, nil, true, false)
		var initial time.Time
		if err := owner.QueryRow(ctx, "SELECT media_verified_at FROM uploads WHERE key=$1", string(key)).Scan(&initial); err != nil {
			t.Fatal(err)
		}
		original := audioObjects(key, source)
		alternate := audioObjects(key, replacement)
		ready := make(chan struct{}, 2)
		original.ready, alternate.ready = ready, ready
		first, second := make(chan struct{}), make(chan struct{})
		original.release, alternate.release = first, second
		read := func(o *verifiedAudioObjects) <-chan error {
			done := make(chan error, 1)
			go func() {
				_, _, _, err := app.NewLibrary(repo, o).ReadAudio(ctx, actor, key)
				done <- err
			}()
			return done
		}
		firstDone, secondDone := read(original), read(alternate)
		for range 2 {
			select {
			case <-ready:
			case <-ctx.Done():
				t.Fatal("overlapping media reads did not reach the object fetch")
			}
		}
		close(first)
		if err := <-firstDone; err != nil {
			t.Fatalf("first verification: %v", err)
		}
		close(second)
		expectValidation(t, <-secondDone)
		if _, _, _, err := app.NewLibrary(repo, audioObjects(key, source)).ReadAudio(ctx, actor, key); err != nil {
			t.Fatalf("same digest could not be verified again: %v", err)
		}
		var retained bool
		if err := owner.QueryRow(ctx, "SELECT sha256=$2 AND media_verified_at=$3 FROM uploads WHERE key=$1", string(key), sourceDigest[:], initial).Scan(&retained); err != nil || !retained {
			t.Fatalf("first digest or legacy verification time was not preserved: %t, %v", retained, err)
		}
	})
}

type verifiedAudioObjects struct {
	*libraryObjects
	ready   chan<- struct{}
	release <-chan struct{}
}

func audioObjects(key domain.UploadKey, data []byte) *verifiedAudioObjects {
	return &verifiedAudioObjects{libraryObjects: &libraryObjects{data: map[string][]byte{string(key): data}}}
}

func (o *verifiedAudioObjects) Head(ctx context.Context, key string) (blob.Object, error) {
	object, err := o.libraryObjects.Head(ctx, key)
	object.ContentType = "audio/wav"
	return object, err
}

func (o *verifiedAudioObjects) Get(ctx context.Context, key string) (io.ReadCloser, error) {
	if o.ready != nil {
		o.ready <- struct{}{}
		select {
		case <-o.release:
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
	return o.libraryObjects.Get(ctx, key)
}
