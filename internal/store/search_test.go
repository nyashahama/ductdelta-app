package store_test

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/nyashahama/ductdelta-app/internal/app"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/library"
	"github.com/nyashahama/ductdelta-app/internal/store"
	"github.com/nyashahama/ductdelta-app/internal/testkit"
	"github.com/nyashahama/ductdelta-app/internal/web"
)

type fixedQueryVector struct{}

func (fixedQueryVector) Embed(_ context.Context, _ string, input string) ([]float32, error) {
	if input != "query" {
		return nil, errors.New("wrong input type")
	}
	v := make([]float32, 1024)
	v[0] = 1
	return v, nil
}

func searchFixture(t testing.TB, pages int) (*library.Searcher, domain.TenantID, domain.EquipmentModelID, *testkit.Postgres) {
	t.Helper()
	pg := testkit.StartPostgres(t)
	ctx := t.Context()
	if err := store.MigrateUp(ctx, pg.OwnerDSN); err != nil {
		t.Fatal(err)
	}
	c, err := pgx.Connect(ctx, pg.OwnerDSN)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = c.Close(context.Background()) }()
	q := func(query string, args ...any) {
		t.Helper()
		if _, err := c.Exec(ctx, query, args...); err != nil {
			t.Fatal(err)
		}
	}
	newID := func() string { return uuid.NewString() }
	makeID := newID()
	model, sibling := newID(), newID()
	q("INSERT INTO manufacturers(id,name) VALUES($1,'Synthetic')", makeID)
	q("INSERT INTO equipment_models(id,manufacturer_id,family,model_pattern,kind) VALUES($2,$1,'Primary','^PRIMARY','other'),($3,$1,'Sibling','^SIBLING','other')", makeID, model, sibling)
	tenant := newID()
	for i, scope := range []string{tenant, tenant, newID()} {
		doc, user, key := newID(), newID(), "t/"+scope+"/uploads/"+newID()+".pdf"
		hash := make([]byte, 32)
		hash[0] = byte(i)
		q("INSERT INTO tenants(id,name) VALUES($1,'Synthetic') ON CONFLICT DO NOTHING", scope)
		q("INSERT INTO users(id,tenant_id,email,name,role) VALUES($1,$2,$3,'Synthetic','lead')", user, scope, fmt.Sprintf("lead%d@example.test", i))
		q("INSERT INTO uploads(key,tenant_id,kind,content_type,bytes,sha256,uploaded_by) VALUES($1,$2,'manual','application/pdf',100,$3,$4)", key, scope, hash, user)
		q("INSERT INTO documents(tenant_id,id,title,kind,blob_key,sha256,status,uploaded_by) VALUES($1,$2,$3,'service',$4,$5,'ready',$6)", scope, doc, fmt.Sprint("Manual ", i), key, hash, user)
		m := model
		if i == 1 {
			m = sibling
		}
		q("INSERT INTO document_models VALUES($1,$2,$3)", scope, doc, m)
		q(`INSERT INTO pages(id,tenant_id,document_id,number,status,image_key,text,text_source,kind,embedding)
		 SELECT (substr(replace($2::uuid::text,'-',''),1,24)||lpad(to_hex($3::int-n),8,'0'))::uuid,$1,$2,n,'done','page.png',CASE WHEN n=1 THEN 'compressor wiring terminal E33' ELSE 'fan maintenance' END,'pdf',CASE WHEN n=1 THEN 'wiring' ELSE 'procedure' END,
		 (CASE WHEN n=1 THEN array[1::real] || array_fill(0::real,ARRAY[1023]) ELSE array[0::real,1::real] || array_fill(0::real,ARRAY[1022]) END)::vector
		 FROM generate_series(1,$3::int)n`, scope, doc, pages)
		q(`INSERT INTO fault_codes(tenant_id,document_id,page_id,code,meaning) SELECT tenant_id,document_id,id,'E33','Synthetic code' FROM pages WHERE document_id=$1 AND number=1`, doc)
		q(`INSERT INTO parts(tenant_id,document_id,page_id,part_number,description) SELECT tenant_id,document_id,id,'HN52KC024','Synthetic part' FROM pages WHERE document_id=$1 AND number=1`, doc)
	}
	pool, err := store.OpenPool(ctx, pg.AppDSN, 0, 5)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	tid, _ := domain.ParseTenantID(tenant)
	mid, _ := domain.ParseEquipmentModelID(model)
	return library.NewSearcher(store.NewSearchStore(pool), fixedQueryVector{}), tid, mid, pg
}

func TestLibraryModelFilterNeverSubstitutesASibling(t *testing.T) {
	reader, tenant, model, _ := searchFixture(t, 3)
	principal := auth.Principal{TenantID: tenant, UserID: domain.UserID(uuid.New()), Role: auth.Tech}
	mux := web.NewMux(nil)
	web.RegisterSearch(mux, &app.ManualSearch{Reader: reader}, func(*http.Request) (auth.Principal, error) { return principal, nil })
	search := func(filter string) domain.SearchResult {
		t.Helper()
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, httptest.NewRequest("GET", "/v1/library/search?q=E33&kind=wiring"+filter, nil))
		var result domain.SearchResult
		if w.Code != http.StatusOK || json.Unmarshal(w.Body.Bytes(), &result) != nil {
			t.Fatalf("search = %d %s", w.Code, w.Body)
		}
		return result
	}
	all := search("")
	if all.EquipmentModelID != nil || len(all.Hits) != 2 || len(all.FaultCodes) != 2 {
		t.Fatalf("unfiltered results = %+v", all)
	}
	for _, hit := range all.Hits {
		if hit.Title == "Manual 2" {
			t.Fatal("another company's document appeared in the library")
		}
	}
	result := search("&equipment_model_id=" + model.String())
	if result.EquipmentModelID == nil || *result.EquipmentModelID != model {
		t.Errorf("wrong model returned: %v", result.EquipmentModelID)
	}
	if len(result.Hits) != 1 || result.Hits[0].Title != "Manual 0" || len(result.FaultCodes) != 1 || result.FaultCodes[0].Title != "Manual 0" {
		t.Errorf("selected model results = %+v", result)
	}
	missing := search("&equipment_model_id=" + uuid.NewString())
	if len(missing.Hits)+len(missing.FaultCodes)+len(missing.Parts) != 0 {
		t.Errorf("unlinked model results = %+v", missing)
	}
}

func TestLibraryLooksUpTheEntireCodeOrPartNumber(t *testing.T) {
	reader, tenant, model, pg := searchFixture(t, 3)
	ctx := t.Context()
	conn, err := pgx.Connect(ctx, pg.OwnerDSN)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = conn.Close(context.Background()) }()
	// These marks occur in the catalogue tables alone. A keyword hit in the
	// page body cannot substitute for the code, meaning or part number.
	_, err = conn.Exec(ctx, `INSERT INTO fault_codes(tenant_id,document_id,page_id,code,meaning)
		SELECT tenant_id,document_id,id,c,'Synthetic code' FROM pages
		CROSS JOIN unnest(ARRAY['7','E33.2','OFF','E33 CODE']) AS code(c) WHERE number=1`)
	if err != nil {
		t.Fatal(err)
	}
	_, err = conn.Exec(ctx, `INSERT INTO parts(tenant_id,document_id,page_id,part_number,description)
		SELECT tenant_id,document_id,id,n,'Synthetic part' FROM pages
		CROSS JOIN unnest(ARRAY['003-420','ABC01','ABC01/2']) AS part(n) WHERE number=1`)
	if err != nil {
		t.Fatal(err)
	}
	principal := auth.Principal{TenantID: tenant, UserID: domain.UserID(uuid.New()), Role: auth.Tech}
	service := app.ManualSearch{Reader: reader}
	search := func(query string) domain.SearchResult {
		t.Helper()
		result, err := service.Search(ctx, principal, domain.SearchRequest{Query: query, EquipmentModelID: &model})
		if err != nil {
			t.Fatal(err)
		}
		return result
	}
	for _, code := range []string{"7", "OFF", "E33.2", "E33 CODE"} {
		result := search(strings.ToLower(code))
		if len(result.FaultCodes) == 0 || result.FaultCodes[0].Code != code || result.FaultCodes[0].Title != "Manual 0" {
			t.Errorf("code %q returned %+v", code, result.FaultCodes)
		}
	}
	for _, number := range []string{"003-420", "ABC01/2"} {
		result := search(number)
		if len(result.Parts) == 0 || result.Parts[0].PartNumber != number || result.Parts[0].Title != "Manual 0" {
			t.Errorf("part %q returned %+v", number, result.Parts)
		}
	}
	if result := search("display shows E33"); len(result.FaultCodes) != 1 || result.FaultCodes[0].Code != "E33" {
		t.Errorf("code in a symptom returned %+v", result.FaultCodes)
	}
	if result := search("E33.9"); len(result.FaultCodes) != 0 {
		t.Error("the broken-up identifier matched a different fault")
	}
	if result := search("%"); len(result.FaultCodes)+len(result.Parts) != 0 {
		t.Error("literal punctuation matched other codes")
	}
}

func TestScopedHybridSearchFusesAndWidens(t *testing.T) {
	s, tid, model, _ := searchFixture(t, 3)
	query := library.SearchRequest{Query: "E33", EquipmentModelID: &model, Kinds: []string{"wiring"}}
	r, err := s.Search(t.Context(), tid, query)
	if err != nil {
		t.Fatal(err)
	}
	if len(r.Hits) != 2 || r.Hits[0].Title != "Manual 0" || r.Hits[1].Title != "Manual 1" || math.Abs(r.Hits[0].Score-2.0/61) > 1e-9 || math.Abs(r.Hits[1].Score-r.Hits[0].Score*0.85) > 1e-9 {
		t.Fatalf("bad scoped ranking: %+v", r.Hits)
	}
	if len(r.FaultCodes) != 1 || r.FaultCodes[0].Code != "E33" {
		t.Fatal(r.FaultCodes)
	}
	query.Query = "HN52KC024"
	r, err = s.Search(t.Context(), tid, query)
	if err != nil || len(r.Parts) != 1 || r.Parts[0].PartNumber != query.Query {
		t.Fatal(r.Parts, err)
	}
	query.Query = "fan"
	query.Kinds = []string{"procedure"}
	r, err = s.Search(t.Context(), tid, query)
	if err != nil || len(r.Hits) != 4 {
		t.Fatal(r.Hits, err)
	}
}

func TestScopedVectorCutoffUsesPageIDForTies(t *testing.T) {
	s, tenant, model, _ := searchFixture(t, 40)
	r, err := s.Search(t.Context(), tenant, library.SearchRequest{
		Query: "unmatched", EquipmentModelID: &model, Limit: 20,
	})
	if err != nil {
		t.Fatal(err)
	}
	var got []int
	for _, hit := range r.Hits {
		if hit.Title != "Manual 0" {
			t.Fatalf("outside the selected model and tenant: %+v", hit)
		}
		got = append(got, hit.PageNumber)
	}
	want := []int{1, 40, 39, 38, 37, 36, 35, 34, 33, 32, 31, 30, 29, 28, 27, 26, 25, 24, 23, 22}
	if !slices.Equal(got, want) {
		t.Fatalf("page numbers = %v, want %v", got, want)
	}
}

func BenchmarkTenantLibrarySearch(b *testing.B) {
	s, tid, model, _ := searchFixture(b, 500)
	samples := make([]float64, 0, b.N)
	queries := []string{"E33", "HN52KC024", "fan maintenance", "compressor wiring"}
	for i := 0; b.Loop(); i++ {
		start := time.Now()
		r, err := s.Search(b.Context(), tid, library.SearchRequest{Query: queries[i%len(queries)], EquipmentModelID: &model})
		if err != nil || len(r.Hits) == 0 {
			b.Fatal(err)
		}
		samples = append(samples, float64(time.Since(start))/float64(time.Millisecond))
	}
	slices.Sort(samples)
	b.ReportMetric(samples[(len(samples)-1)*95/100], "p95-ms")
}
