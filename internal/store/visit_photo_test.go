package store_test

import (
	"bytes"
	"fmt"
	"image"
	"image/png"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/nyashahama/ductdelta-app/internal/app"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/store"
	"github.com/nyashahama/ductdelta-app/internal/testkit"
	"github.com/nyashahama/ductdelta-app/internal/web"
)

func TestVisitPhotosFollowTheSessionAndEvent(t *testing.T) {
	ctx := t.Context()
	pg := testkit.StartPostgres(t)
	if err := store.MigrateUp(ctx, pg.OwnerDSN); err != nil {
		t.Fatal(err)
	}
	pool, err := store.OpenPool(ctx, pg.AppDSN, 0, 4)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	c := connectOwner(t, ctx, pg.OwnerDSN)
	a := seedServiceFixture(t, ctx, c, "Synthetic visit")
	b := seedServiceFixture(t, ctx, c, "Other tenant")
	uuid := func() string { return uuidText(t, ctx, c) }
	tech := func(f serviceFixture) auth.Principal {
		id, _ := domain.ParseTenantID(f.tenant)
		user, _ := domain.ParseUserID(f.user)
		return auth.Principal{TenantID: id, UserID: user, Role: auth.Tech}
	}
	actor := tech(a)
	coworker := actor
	coworker.UserID, _ = domain.ParseUserID(uuid())
	runSQL(t, ctx, c, "INSERT INTO users(id,tenant_id,name,email,role) VALUES($1,$2,'Second','coworker@example.test','tech')", coworker.UserID.String(), a.tenant)
	job, _ := domain.ParseJobID(uuid())
	runSQL(t, ctx, c, "INSERT INTO jobs(id,tenant_id,assigned_to,created_by,asset_id) VALUES($1,$2,$3,$3,$4)", job.String(), a.tenant, a.user, a.asset)
	objects := sessionPhotos{&libraryObjects{data: map[string][]byte{}}}
	// Distinct dimensions distinguish the photos. A decoder must discard
	// the marker, just as it does with camera metadata.
	upload := func(width int) domain.UploadKey {
		t.Helper()
		var original bytes.Buffer
		if err := png.Encode(&original, image.NewGray(image.Rect(0, 0, width, 3))); err != nil {
			t.Fatal(err)
		}
		original.WriteString("private camera label")
		key := "t/" + a.tenant + "/uploads/" + uuid()
		objects.data[key] = original.Bytes()
		runSQL(t, ctx, c, "INSERT INTO uploads(key,tenant_id,kind,content_type,bytes,uploaded_by) VALUES($1,$2,'photo','image/png',$3,$4)", key, a.tenant, original.Len(), a.user)
		return domain.UploadKey(key)
	}
	first, second, extra := upload(4), upload(5), upload(6)
	service := app.NewDiagnosis(store.NewSessions(pool), nil, ctx, nil, app.NewLibrary(store.NewLibraryStore(pool, nil), objects))
	t.Cleanup(service.Wait)
	sid, _ := domain.ParseSessionID(uuid())
	visit, err := service.Start(ctx, actor, store.StartSession{ID: sid, JobID: job, Symptom: "Synthetic issue", Source: "typed", PhotoKeys: []domain.UploadKey{first, second}})
	if err != nil {
		t.Fatal(err)
	}
	service.Wait()
	photoID, _ := domain.ParseEventID(uuid())
	if _, err := service.Append(ctx, actor, sid, domain.Event{ID: photoID, Kind: domain.EventPhoto, Payload: []byte(fmt.Sprintf(`{"v":1,"key":%q}`, extra))}); err != nil {
		t.Fatal(err)
	}
	noteID, _ := domain.ParseEventID(uuid())
	if _, err := service.Append(ctx, actor, sid, domain.Event{ID: noteID, Kind: domain.EventNote, Payload: []byte(`{"v":1,"text":"Later note"}`)}); err != nil {
		t.Fatal(err)
	}
	viewer := actor
	mux := http.NewServeMux()
	web.RegisterSessions(mux, service, nil, func(*http.Request) (auth.Principal, error) {
		if viewer.UserID.IsZero() {
			return viewer, domain.ErrUnauthenticated
		}
		return viewer, nil
	})
	get := func(session string, event domain.EventID, number string, status, width int) {
		t.Helper()
		path := "/v1/sessions/" + session + "/events/" + event.String() + "/photos/" + number
		out := httptest.NewRecorder()
		mux.ServeHTTP(out, httptest.NewRequest(http.MethodGet, path, nil))
		if out.Code != status {
			t.Fatalf("GET %s: status %d, want %d", path, out.Code, status)
		}
		if bytes.Contains(out.Body.Bytes(), []byte("private camera label")) || bytes.Contains(out.Body.Bytes(), []byte(a.tenant)) {
			t.Fatal("disclosed original or storage key")
		}
		if status != http.StatusOK {
			if out.Header().Get("Content-Type") == "image/png" {
				t.Fatal("error returned image data")
			}
			return
		}
		if out.Header().Get("Content-Type") != "image/png" || out.Header().Get("Cache-Control") != "private, no-store" || out.Header().Get("X-Content-Type-Options") != "nosniff" {
			t.Fatalf("photo headers: %v", out.Header())
		}
		photo, err := png.Decode(out.Body)
		if err != nil || photo.Bounds().Dx() != width {
			t.Fatalf("wrong image for %s, want width %d, error %v", path, width, err)
		}
	}
	symptom := visit.Events[0].ID
	id := sid.String()
	get(id, symptom, "1", 200, 4)
	get(id, symptom, "2", 200, 5)
	get(id, photoID, "1", 200, 6)
	get(id, photoID, "2", 404, 0)
	get(id, symptom, "3", 404, 0)
	get(id, symptom, "0", 400, 0)
	get(id, symptom, "abc", 400, 0)
	get(id, noteID, "1", 404, 0)
	get(a.session, photoID, "1", 404, 0)
	viewer = auth.Principal{}
	get(id, photoID, "1", 401, 0)
	viewer = tech(b)
	viewer.Role = auth.Admin
	get(id, photoID, "1", 404, 0)
	viewer = coworker
	get(id, photoID, "1", 403, 0)
	viewer.Role = auth.Lead
	get(id, photoID, "1", 200, 6)
	// Simulate a change after the upload was accepted, keeping the same size.
	viewer = actor
	raw := objects.data[string(extra)]
	raw[len(raw)-1] ^= 1
	get(id, photoID, "1", 422, 0)
	raw[len(raw)-1] ^= 1
	get(id, photoID, "1", 200, 6)
}
