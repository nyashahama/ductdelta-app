package store_test

import (
	"bytes"
	"errors"
	"image/png"
	"testing"

	"github.com/nyashahama/ductdelta-app/internal/app"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/store"
)

func TestNameplateFollowsEquipmentAccess(t *testing.T) {
	f := openFieldTest(t)
	ctx := t.Context()
	tenant := f.tech.TenantID.String()
	key := domain.UploadKey("t/" + tenant + "/uploads/" + uuidText(t, ctx, f.owner))
	original := append(originalPNGFixture(t), []byte("private camera location")...)
	objects := sessionPhotos{&libraryObjects{data: map[string][]byte{string(key): original}}}
	field := app.NewField(store.NewField(f.pool), app.NewLibrary(store.NewLibraryStore(f.pool, nil), objects))
	runSQL(t, ctx, f.owner, "INSERT INTO uploads(key,tenant_id,kind,content_type,bytes,uploaded_by) VALUES($1,$2,'photo','image/png',$3,$4)",
		string(key), tenant, len(original), f.tech.UserID.String())
	site, _ := domain.ParseSiteID(uuidText(t, ctx, f.owner))
	if _, _, err := field.CreateSite(ctx, f.tech, domain.SiteInput{ID: site, Name: "Synthetic office"}); err != nil {
		t.Fatal(err)
	}
	makeUnit := func(plate *domain.UploadKey) domain.AssetID {
		t.Helper()
		id, _ := domain.ParseAssetID(uuidText(t, ctx, f.owner))
		input := domain.AssetInput{ID: id, SiteID: site, ManufacturerText: "Aurora", ModelText: "AR-48", NameplatePhotoKey: plate}
		if _, _, err := field.CreateAsset(ctx, f.tech, input); err != nil {
			t.Fatal(err)
		}
		return id
	}
	unit := makeUnit(&key)
	noPhoto := makeUnit(nil)
	checkDenied := func(actor auth.Principal, id domain.AssetID, want error) {
		t.Helper()
		data, _, err := field.Nameplate(ctx, actor, id)
		if !errors.Is(err, want) || len(data) > 0 {
			t.Fatalf("denied request returned %d bytes and %v, want %v", len(data), err, want)
		}
	}
	checkDenied(auth.Principal{}, unit, domain.ErrUnauthenticated)
	checkDenied(f.other, unit, domain.ErrNotFound)
	checkDenied(f.lead, noPhoto, domain.ErrNotFound)
	for _, actor := range []auth.Principal{f.tech, f.lead} {
		data, kind, err := field.Nameplate(ctx, actor, unit)
		if err != nil || kind != "image/png" || bytes.Contains(data, []byte("private camera location")) {
			t.Fatalf("nameplate for %s: kind %s, error %v", actor.Role, kind, err)
		}
		picture, err := png.Decode(bytes.NewReader(data))
		if err != nil || picture.Bounds().Dx() != 3 {
			t.Fatalf("unexpected nameplate: %v", err)
		}
	}
	// Same length, different bytes. A view can never authorize a replacement.
	original[len(original)-1] ^= 1
	if data, _, err := field.Nameplate(ctx, f.tech, unit); err == nil || len(data) != 0 {
		t.Fatal("served changed upload")
	}
	original[len(original)-1] ^= 1
	runSQL(t, ctx, f.owner, "UPDATE uploads SET referenced_at=NULL WHERE key=$1", string(key))
	checkDenied(f.tech, unit, domain.ErrNotFound)
}
