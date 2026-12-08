//go:build smoke

package store_test

import (
	"encoding/json"
	"slices"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/store"
	"github.com/nyashahama/ductdelta-app/internal/testkit"
)

// The design-point load fixture has 24,000 pages in a large tenant. Scope
// every manual to the same model to exercise session capture at that size.
func TestSessionContextAtLargeTenantSize(t *testing.T) {
	ctx := t.Context()
	pg := testkit.StartPostgres(t)
	if err := store.MigrateUp(ctx, pg.OwnerDSN); err != nil {
		t.Fatal(err)
	}
	db := connectOwner(t, ctx, pg.OwnerDSN)
	f := seedServiceFixture(t, ctx, db, "Synthetic session scale")
	model := uuidText(t, ctx, db)
	runSQL(t, ctx, db, `WITH maker AS (INSERT INTO manufacturers(name) VALUES ('Synthetic scale') RETURNING id)
		INSERT INTO equipment_models(id,manufacturer_id,family,model_pattern,kind) SELECT $1,id,'DD','DD','other' FROM maker`, model)
	runSQL(t, ctx, db, "UPDATE assets SET equipment_model_id=$1 WHERE id=$2", model, f.asset)
	runSQL(t, ctx, db, `INSERT INTO documents(id,tenant_id,title,kind,blob_key,sha256,status,uploaded_by)
		SELECT uuidv7(),d.tenant_id,'Scale manual '||n,'service',d.blob_key,sha256(convert_to('scale-'||n,'UTF8')),'ready',d.uploaded_by
		FROM documents d CROSS JOIN generate_series(2,80) n WHERE d.id=$1`, f.doc)
	runSQL(t, ctx, db, "INSERT INTO document_models SELECT tenant_id,id,$1 FROM documents", model)
	runSQL(t, ctx, db, `INSERT INTO pages(tenant_id,document_id,number,status,image_key,text,text_source,kind)
		SELECT d.tenant_id,d.id,n,'done','synthetic/'||d.id||'/'||n,'Synthetic observations','pdf','spec'
		FROM documents d CROSS JOIN generate_series(1,300) n WHERE (d.id, n) <> ($1::uuid, 1)`, f.doc)
	runSQL(t, ctx, db, `INSERT INTO fault_codes(tenant_id,document_id,page_id,code,meaning)
		SELECT tenant_id,document_id,id,'E'||number,'Synthetic observation' FROM pages WHERE number%30=0`)
	runSQL(t, ctx, db, `INSERT INTO jobs(id,tenant_id,asset_id,created_by,assigned_to,status,opened_at,closed_at,reported_fault)
		SELECT uuidv7(),$1,$2,$3,$3,'closed',now()-n*interval '1 day',now()-n*interval '1 day','Synthetic prior job'
		FROM generate_series(1,200) n`, f.tenant, f.asset, f.user)
	runSQL(t, ctx, db, "ANALYZE")
	var pages, codes int
	if err := db.QueryRow(ctx, "SELECT (SELECT count(*) FROM pages), (SELECT count(*) FROM fault_codes)").Scan(&pages, &codes); err != nil || pages != 24000 || codes != 800 {
		t.Fatalf("fixture has %d pages, %d codes: %v", pages, codes, err)
	}
	pool, err := store.OpenPool(ctx, pg.AppDSN, 0, 4)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	sessions := store.NewSessions(pool)
	tenant, _ := domain.ParseTenantID(f.tenant)
	user, _ := domain.ParseUserID(f.user)
	tech := auth.Principal{TenantID: tenant, UserID: user, Role: auth.Tech}
	var starts, reads []time.Duration
	for range 100 {
		job := domain.JobID(uuid.Must(uuid.NewV7()))
		session := domain.SessionID(uuid.Must(uuid.NewV7()))
		runSQL(t, ctx, db, "INSERT INTO jobs(id,tenant_id,asset_id,created_by,assigned_to) VALUES($1,$2,$3,$4,$4)", job.String(), f.tenant, f.asset, f.user)
		begin := time.Now()
		start, err := sessions.Start(ctx, tech, store.StartSession{ID: session, JobID: job, Symptom: "Display flashes", Source: "typed"})
		starts = append(starts, time.Since(begin))
		if err != nil || start.Lease == nil {
			t.Fatalf("start session: %v", err)
		}
		begin = time.Now()
		generation, err := sessions.Generation(ctx, tenant, session, *start.Lease)
		reads = append(reads, time.Since(begin))
		if err != nil {
			t.Fatal(err)
		}
		var snapshot struct {
			Manuals int               `json:"available_manual_count"`
			Jobs    []json.RawMessage `json:"recent_jobs"`
			Codes   []json.RawMessage `json:"fault_codes"`
		}
		if err := json.Unmarshal([]byte(generation.PromptContext), &snapshot); err != nil ||
			snapshot.Manuals != 80 || len(snapshot.Codes) != 150 || len(snapshot.Jobs) != 5 {
			t.Fatalf("session context: manuals=%d codes=%d jobs=%d: %v", snapshot.Manuals, len(snapshot.Codes), len(snapshot.Jobs), err)
		}
	}
	slices.Sort(starts)
	slices.Sort(reads)
	t.Logf("100 sequential sessions over %d pages and %d codes: start p50=%v p95=%v; generation read p50=%v p95=%v", pages, codes, starts[49], starts[94], reads[49], reads[94])
}
