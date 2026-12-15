package store_test

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/nyashahama/ductdelta-app/internal/app"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/store"
	"github.com/nyashahama/ductdelta-app/internal/testkit"
	"github.com/nyashahama/ductdelta-app/internal/web"
)

type bundleSigner struct {
	keys []string
	ttl  time.Duration
}

func (s *bundleSigner) PresignGet(_ context.Context, key string, ttl time.Duration) (string, error) {
	s.keys = append(s.keys, key)
	s.ttl = ttl
	return "https://objects.example.test/signed-page", nil
}

func TestPrefetchSignsOnlyCanonicalVisiblePages(t *testing.T) {
	pg := testkit.StartPostgres(t)
	ctx := t.Context()
	if err := store.MigrateUp(ctx, pg.OwnerDSN); err != nil {
		t.Fatal(err)
	}
	owner := connectOwner(t, ctx, pg.OwnerDSN)
	own := seedServiceFixture(t, ctx, owner, "Service A")
	foreign := seedServiceFixture(t, ctx, owner, "Service B")
	makeID, modelID := uuid.NewString(), uuid.NewString()
	runSQL(t, ctx, owner, "INSERT INTO manufacturers(id,name) VALUES($1,'Synthetic manufacturer')", makeID)
	runSQL(t, ctx, owner, "INSERT INTO equipment_models(id,manufacturer_id,family,model_pattern,kind) VALUES($1,$2,'Test family','^DD','other')", modelID, makeID)
	for _, f := range []serviceFixture{own, foreign} {
		runSQL(t, ctx, owner, "UPDATE assets SET equipment_model_id=$1 WHERE id=$2", modelID, f.asset)
		runSQL(t, ctx, owner, "INSERT INTO document_models(tenant_id,document_id,equipment_model_id) VALUES($1,$2,$3)", f.tenant, f.doc, modelID)
		runSQL(t, ctx, owner, "INSERT INTO parts(tenant_id,document_id,page_id,part_number,description) VALUES($1,$2,$3,'003-420',$4)", f.tenant, f.doc, f.page, "Sensor "+f.tenant)
		runSQL(t, ctx, owner, "INSERT INTO fault_codes(tenant_id,document_id,page_id,code,meaning) VALUES($1,$2,$3,'E55',$4)", f.tenant, f.doc, f.page, "Synthetic meaning "+f.tenant)
	}
	pool, err := store.OpenPool(ctx, pg.AppDSN, 0, 2)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	signer := new(bundleSigner)
	tid, _ := domain.ParseTenantID(own.tenant)
	uid, _ := domain.ParseUserID(own.user)
	mux := web.NewMux(nil)
	web.RegisterSearch(mux, &app.ManualSearch{Bundles: store.NewSearchStore(pool), Signer: signer}, func(*http.Request) (auth.Principal, error) {
		return auth.Principal{TenantID: tid, UserID: uid, Role: auth.Tech}, nil
	})
	get := func() *httptest.ResponseRecorder {
		t.Helper()
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, httptest.NewRequest("GET", "/v1/library/prefetch?asset_ids="+own.asset+","+foreign.asset, nil))
		return w
	}
	w := get()
	var b store.OfflineBundle
	if err := json.Unmarshal(w.Body.Bytes(), &b); err != nil || w.Code != 200 || len(b.Pages) != 1 || len(b.FaultCodes) != 1 || b.Pages[0].ID != own.page || b.Pages[0].ImageURL == "" || b.FaultCodes[0].Meaning != "Synthetic meaning "+own.tenant || strings.Contains(w.Body.String(), foreign.tenant) || strings.Contains(w.Body.String(), "uploads/") {
		t.Fatal(w.Code, w.Body.String(), err)
	}
	if len(b.Parts) != 1 {
		t.Fatalf("expected exactly one authorised part in the offline bundle: %+v", b.Parts)
	}
	part := b.Parts[0]
	if part.PartNumber != "003-420" || part.Description != "Sensor "+own.tenant || part.PageID.String() != own.page || part.DocumentID.String() != own.doc || part.PageNumber != 1 {
		t.Fatalf("wrong part or citation: %+v", part)
	}
	if len(signer.keys) != 1 || signer.keys[0] != domain.PageImageKey(own.tenant, own.doc, 1) || signer.ttl != 10*time.Minute {
		t.Fatalf("signed wrong page or expiry: %+v", signer)
	}
	// A single-unit download must identify the model that supplied its pages.
	// A stale job on a phone may still show the unit's previous model.
	for _, tc := range []struct{ asset, model string }{{foreign.asset, ""}, {own.asset, modelID}} {
		single := httptest.NewRecorder()
		mux.ServeHTTP(single, httptest.NewRequest("GET", "/v1/library/prefetch?asset_ids="+tc.asset, nil))
		var body struct {
			Model string             `json:"equipment_model_id"`
			Pages []json.RawMessage  `json:"pages"`
			Parts []domain.PartMatch `json:"parts"`
		}
		if err := json.Unmarshal(single.Body.Bytes(), &body); err != nil || single.Code != 200 || body.Model != tc.model || (len(body.Pages) > 0) != (tc.model != "") || len(body.Parts) != len(body.Pages) {
			t.Fatalf("wrong unit on single-asset download: %d %s %v", single.Code, single.Body.String(), err)
		}
	}
	signed := len(signer.keys)
	runSQL(t, ctx, owner, "UPDATE pages SET image_key=$1 WHERE id=$2", domain.PageImageKey(own.tenant, foreign.doc, 1), own.page)
	w = get()
	if w.Code != http.StatusNotFound || len(signer.keys) != signed {
		t.Fatalf("signed key for a different document: status=%d calls=%d", w.Code, len(signer.keys))
	}
}
