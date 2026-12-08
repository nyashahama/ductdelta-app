package store_test

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"image"
	"image/png"
	"net/http"
	"net/http/httptest"
	"testing"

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
	var picture bytes.Buffer
	if err := png.Encode(&picture, image.NewRGBA(image.Rect(0, 0, 3, 2))); err != nil {
		t.Fatal(err)
	}
	key := domain.UploadKey("t/" + tenant + "/uploads/" + uuidText(t, ctx, owner))
	good := domain.UploadKey("t/" + tenant + "/uploads/" + uuidText(t, ctx, owner))
	runSQL(t, ctx, owner, `INSERT INTO uploads (key,tenant_id,kind,content_type,bytes,uploaded_by)
		VALUES ($1,$2,'photo','image/png',$4,$3),($5,$2,'photo','image/png',$4,$3)`, string(key), tenant, user, picture.Len(), string(good))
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
	objects := sessionPhotos{&libraryObjects{data: map[string][]byte{string(key): bytes.Repeat([]byte("x"), picture.Len()), string(good): picture.Bytes()}}}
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
	post(good, http.StatusCreated)
	service.Wait()
	var referenceOK bool
	if err := owner.QueryRow(ctx, "SELECT media_verified_at IS NOT NULL AND referenced_at IS NOT NULL FROM uploads WHERE key=$1", string(good)).Scan(&referenceOK); err != nil || !referenceOK {
		t.Fatalf("valid photo reference = %t, %v", referenceOK, err)
	}
	if err := objects.Delete(ctx, string(good)); err != nil {
		t.Fatal(err)
	}
	post(good, http.StatusOK)
}

type sessionPhotos struct{ *libraryObjects }

func (s sessionPhotos) Head(ctx context.Context, key string) (blob.Object, error) {
	object, err := s.libraryObjects.Head(ctx, key)
	object.ContentType = "image/png"
	return object, err
}
