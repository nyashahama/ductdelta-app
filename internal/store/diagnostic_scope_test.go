package store_test

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"

	"github.com/nyashahama/ductdelta-app/internal/brain"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/llm"
	"github.com/nyashahama/ductdelta-app/internal/store"
	"github.com/nyashahama/ductdelta-app/internal/testkit"
)

func TestDiagnosticPagesRequireCurrentModelLink(t *testing.T) {
	ctx := t.Context()
	pg := testkit.StartPostgres(t)
	if err := store.MigrateUp(ctx, pg.OwnerDSN); err != nil {
		t.Fatal(err)
	}
	db := connectOwner(t, ctx, pg.OwnerDSN)
	f := seedServiceFixture(t, ctx, db, "Synthetic unit")
	other := seedServiceFixture(t, ctx, db, "Other company")
	maker, model := uuidText(t, ctx, db), uuidText(t, ctx, db)
	runSQL(t, ctx, db, "INSERT INTO manufacturers(id,name) VALUES($1,'Synthetic OEM')", maker)
	runSQL(t, ctx, db, "INSERT INTO equipment_models(id,manufacturer_id,family,model_pattern,kind) VALUES($1,$2,'Family','DD','other')", model, maker)
	runSQL(t, ctx, db, "INSERT INTO document_models(tenant_id,document_id,equipment_model_id) VALUES($1,$2,$3),($4,$5,$3)", f.tenant, f.doc, model, other.tenant, other.doc)
	pool, err := store.OpenPool(ctx, pg.AppDSN, 0, 3)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	retrieval := brain.NewRetrieval(store.NewSessions(pool), nil)
	tid, _ := domain.ParseTenantID(f.tenant)
	modelID, _ := domain.ParseEquipmentModelID(model)
	foreignID, _ := domain.ParseEquipmentModelID(uuidText(t, ctx, db))
	read := llm.ToolCall{Name: "read_pages", Input: json.RawMessage(fmt.Sprintf(`{"page_ids":[%q,%q],"include_images":true}`, f.page, other.page))}
	check := func(id *domain.EquipmentModelID, want int) {
		t.Helper()
		known, err := retrieval.Known(ctx, tid, brain.Context{EquipmentModelID: id}, []domain.SourceRef{
			{Source: domain.SourcePage, ID: f.page}, {Source: domain.SourcePage, ID: other.page},
		})
		if err != nil || len(known) != want {
			t.Errorf("known sources for %v = %v, %v", id, known, err)
		}
		res, err := retrieval.Call(ctx, tid, brain.Context{EquipmentModelID: id}, read)
		if err != nil || len(res.Sources) != want || len(res.ImageKeys) != want || strings.Contains(res.Text, other.page) || strings.Contains(res.Text, f.page) != (want == 1) {
			t.Errorf("unit %v returned %d sources, %d images, %q, %v", id, len(res.Sources), len(res.ImageKeys), res.Text, err)
		}
	}
	check(&modelID, 1)
	check(nil, 0)
	check(&foreignID, 0)
	runSQL(t, ctx, db, "DELETE FROM document_models WHERE document_id=$1", f.doc)
	check(&modelID, 0)
}
