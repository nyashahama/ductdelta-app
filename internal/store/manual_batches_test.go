package store_test

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/nyashahama/ductdelta-app/internal/app"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/jobs"
	"github.com/nyashahama/ductdelta-app/internal/llm"
	"github.com/nyashahama/ductdelta-app/internal/store"
	"github.com/nyashahama/ductdelta-app/internal/testkit"
	"github.com/riverqueue/river"
	"github.com/riverqueue/river/riverdriver/riverpgxv5"
)

func TestManualBatchRestartRecoversOneAmbiguousDispatch(t *testing.T) {
	ctx := t.Context()
	cluster := testkit.StartPostgres(t)
	if err := store.MigrateUp(ctx, cluster.OwnerDSN); err != nil {
		t.Fatal(err)
	}
	owner := connectOwner(t, ctx, cluster.OwnerDSN)
	key := "t/" + libraryTenant + "/uploads/" + uuidText(t, ctx, owner)
	pdf := testkit.SyntheticManual()
	digest := sha256.Sum256(pdf)
	statements := []string{
		`INSERT INTO tenants (id,name) VALUES ('` + libraryTenant + `','Tenant A'), ('` + libraryOtherTenant + `','Tenant B')`,
		`INSERT INTO users (id,tenant_id,email,name,role) VALUES ('` + libraryLead + `','` + libraryTenant + `','lead@example.test','Lead','lead')`,
	}
	for _, q := range statements {
		if _, err := owner.Exec(ctx, q); err != nil {
			t.Fatal(err)
		}
	}
	runSQL(t, ctx, owner, `INSERT INTO uploads(key,tenant_id,kind,content_type,bytes,sha256,uploaded_by)
		VALUES ($1,$2,'manual','application/pdf',$3,$4,$5)`, key, libraryTenant, len(pdf), digest[:], libraryLead)
	runSQL(t, ctx, owner, `INSERT INTO documents(id,tenant_id,title,kind,blob_key,sha256,uploaded_by)
		VALUES ($1,$2,'Manual','service',$3,$4,$5)`, libraryDoc1, libraryTenant, key, digest[:], libraryLead)
	pool, err := store.OpenPool(ctx, cluster.AppDSN, 0, 4)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	objects := &libraryObjects{data: map[string][]byte{key: pdf}}
	provider := &ambiguousManualBatchProvider{}
	server := httptest.NewServer(provider)
	defer server.Close()
	analyzer, err := llm.NewManualAnalyzer(server.URL, "synthetic", server.Client())
	if err != nil {
		t.Fatal(err)
	}
	workers := river.NewWorkers()
	queue, err := river.NewClient(riverpgxv5.New(pool), &river.Config{Schema: store.RiverSchema, Workers: workers})
	if err != nil {
		t.Fatal(err)
	}
	repo := store.NewLibraryStore(pool, queue)
	batch := app.NewManualBatches(repo, store.NewModelBudget(pool), analyzer, objects)
	if err := jobs.RegisterLibraryWorkers(workers, jobs.LibraryWorkers{Repository: repo, Objects: objects, Renderer: fixtureRenderer{}, Analyzer: analyzer, Batches: batch, IngestUseBatch: true}); err != nil {
		t.Fatal(err)
	}
	if _, err := jobs.RegisterManualBatches(workers, batch); err != nil {
		t.Fatal(err)
	}
	ingest := domain.IngestDocument{Tenant: libraryTenant, Document: libraryDoc1, Generation: 1}
	if err := repo.StartIngestPages(ctx, ingest, 21, true); err != nil {
		t.Fatal(err)
	}
	// A retried ingest job still uses its original path after a config change.
	if err := repo.StartIngestPages(ctx, ingest, 21, false); err != nil {
		t.Fatal(err)
	}
	pageText := strings.Repeat("Synthetic manual instructions. ", 10)
	pages := make([]domain.ProcessPage, 3)
	for i := range pages {
		p := &pages[i]
		*p = domain.ProcessPage{Tenant: libraryTenant, Document: libraryDoc1, Number: i + 1, Generation: 1}
		if err := owner.QueryRow(ctx, `SELECT id::text FROM pages WHERE document_id=$1 AND number=$2`, p.Document, p.Number).Scan(&p.Page); err != nil {
			t.Fatal(err)
		}
		source, err := repo.PendingPageSource(ctx, *p)
		if err != nil || !source.UsesBatch {
			t.Fatalf("selected batch source = %+v, %v", source, err)
		}
		if err := repo.SavePreparedBatchPage(ctx, *p, pageText, func(ctx context.Context, key string) error {
			return objects.Put(ctx, key, "image/png", []byte("synthetic PNG"))
		}); err != nil {
			t.Fatal(err)
		}
		if _, err := batch.Analyze(ctx, *p, pageText); !errors.Is(err, app.ErrManualBatchPending) {
			t.Fatalf("queued analysis = %v", err)
		}
	}
	if err := store.WithTenantTx(ctx, pool, libraryOtherTenant, func(tx pgx.Tx) error {
		var count int
		if err := tx.QueryRow(ctx, `SELECT count(*) FROM manual_batch_calls`).Scan(&count); err != nil {
			return err
		}
		if count != 0 {
			return fmt.Errorf("another tenant could read %d batch requests", count)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	counts := func(query string, want int) {
		t.Helper()
		var got int
		if err := owner.QueryRow(ctx, query).Scan(&got); err != nil || got != want {
			t.Fatalf("count = %d, want %d, err %v for %s", got, want, err, query)
		}
	}
	age := func() {
		t.Helper()
		if _, err := owner.Exec(ctx, `UPDATE manual_batch_calls SET updated_at=now()-interval '2 minutes'`); err != nil {
			t.Fatal(err)
		}
	}
	if err := batch.Schedule(ctx); err != nil {
		t.Fatal(err)
	}
	counts(`SELECT count(*) FROM river.river_job WHERE kind='manual_batch_tenant_cycle' AND args->>'tenant_id'='`+libraryTenant+`'`, 1)
	tenant, _ := domain.ParseTenantID(libraryTenant)
	if err := batch.RunTenantCycle(ctx, tenant); err == nil {
		t.Fatal("ambiguous submission returned success")
	}
	counts(`SELECT count(*) FROM manual_batch_calls WHERE status='uncertain' AND reservation_id IS NOT NULL`, 3)
	counts(`SELECT count(*) FROM model_call_reservations`, 3)
	counts(`SELECT count(*) FROM audit_log WHERE action='manual_batch_needs_reconciliation'`, 1)
	// A new service has only committed database state and the provider API.
	batch = app.NewManualBatches(store.NewLibraryStore(pool, queue), store.NewModelBudget(pool), analyzer, objects)
	age()
	if err := batch.RunTenantCycle(ctx, tenant); err != nil {
		t.Fatal(err)
	}
	counts(`SELECT count(*) FROM manual_batch_calls WHERE status='uncertain'`, 3)
	provider.mu.Lock()
	provider.visible = true
	provider.mu.Unlock()
	age()
	if err := batch.RunTenantCycle(ctx, tenant); err != nil {
		t.Fatal(err)
	}
	for _, p := range pages[:2] {
		got, err := batch.Analyze(ctx, p, pageText)
		if err != nil || got.Kind != "procedure" || got.Text != pageText {
			t.Fatalf("recovered analysis = %+v, %v", got, err)
		}
	}
	if _, err := batch.Analyze(ctx, pages[2], pageText); !errors.Is(err, app.ErrManualBatchFailed) {
		t.Fatalf("expired analysis = %v", err)
	}
	counts(`SELECT count(*) FROM manual_batch_calls WHERE status='ready' AND provider_id='msgbatch_expected'`, 2)
	counts(`SELECT count(*) FROM model_call_reservations`, 0)
	counts(`SELECT count(*) FROM llm_calls WHERE purpose='classify_page' AND cost_usd > 0`, 2)
	counts(`SELECT count(*) FROM audit_log WHERE action='manual_batch_needs_reconciliation'`, 1)
	if err := batch.RunTenantCycle(ctx, tenant); err != nil {
		t.Fatal(err)
	}
	const signedRequest = "synthetic-batch-offboarding"
	if err := store.MarkOffboarding(ctx, cluster.OwnerDSN, tenant, "Tenant A", signedRequest); err != nil {
		t.Fatal(err)
	}
	if err := store.RecordOffboardingDisposition(ctx, cluster.OwnerDSN, tenant, "Tenant A", signedRequest, store.OffboardingDisposition{Kind: "declined", EvidenceRef: "synthetic-owner-decline"}); err != nil {
		t.Fatal(err)
	}
	runSQL(t, ctx, owner, `UPDATE uploads SET created_at=now()-interval '11 minutes' WHERE tenant_id=$1`, tenant.String())
	runSQL(t, ctx, owner, `UPDATE river.river_job SET state='running' WHERE kind='manual_batch_tenant_cycle'`)
	purger := &offboardPurger{}
	if err := store.FinalizeTenantOffboarding(ctx, cluster.OwnerDSN, tenant, "Tenant A", purger); err == nil || purger.tenant != "" {
		t.Fatalf("offboarding did not wait for the original archive: %v", err)
	}
	backupDSN := enableArchiveOperator(t, cluster, owner)
	operator := newArchiveFixture(t, objects, false)
	if count, err := store.ArchiveOriginals(ctx, backupDSN, 10, operator.Copy); err != nil || count != 1 {
		t.Fatalf("archive original manual = %d, %v", count, err)
	}
	if err := store.FinalizeTenantOffboarding(ctx, cluster.OwnerDSN, tenant, "Tenant A", purger); err == nil || !strings.Contains(err.Error(), "background jobs must finish") || purger.tenant != "" {
		t.Fatalf("final offboarding did not wait for a running manual batch: %v", err)
	}
	runSQL(t, ctx, owner, `UPDATE river.river_job SET state='available' WHERE kind='manual_batch_tenant_cycle'`)
	if err := store.FinalizeTenantOffboarding(ctx, cluster.OwnerDSN, tenant, "Tenant A", purger); err != nil {
		t.Fatalf("final offboarding after worker stopped: %v", err)
	}
	if err := repo.EnqueueManualBatchTenant(ctx, tenant); err != nil {
		t.Fatalf("stale discovery: %v", err)
	}
	counts(`SELECT count(*) FROM river.river_job WHERE args->>'tenant_id'='`+libraryTenant+`'`, 0)
	provider.mu.Lock()
	defer provider.mu.Unlock()
	if provider.posts != 1 || provider.unexpectedResults == 0 {
		t.Fatalf("provider POSTs = %d, wrong candidate inspections = %d", provider.posts, provider.unexpectedResults)
	}
}

type ambiguousManualBatchProvider struct {
	mu                sync.Mutex
	ids               []string
	visible           bool
	posts             int
	unexpectedResults int
}

func (p *ambiguousManualBatchProvider) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	p.mu.Lock()
	defer p.mu.Unlock()
	w.Header().Set("Content-Type", "application/json")
	const base = "/v1/messages/batches"
	batch := func(id string) string {
		return fmt.Sprintf(`{"id":%q,"type":"message_batch","processing_status":"ended","created_at":%q,"request_counts":{"succeeded":2,"expired":1}}`, id, time.Now().UTC().Format(time.RFC3339Nano))
	}
	switch r.Method + " " + r.URL.Path {
	case "POST " + base:
		var input struct {
			Requests []struct {
				ID string `json:"custom_id"`
			} `json:"requests"`
		}
		if err := json.NewDecoder(r.Body).Decode(&input); err != nil {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		p.posts++
		for _, req := range input.Requests {
			p.ids = append(p.ids, req.ID)
		}
		w.WriteHeader(http.StatusInternalServerError)
		_, _ = fmt.Fprint(w, `{"type":"error","error":{"type":"api_error","message":"response lost after acceptance"}}`)
	case "GET " + base:
		if p.visible {
			_, _ = fmt.Fprintf(w, `{"data":[%s,%s],"has_more":false}`, batch("msgbatch_unrelated"), batch("msgbatch_expected"))
		} else {
			_, _ = fmt.Fprint(w, `{"data":[],"has_more":false}`)
		}
	case "GET " + base + "/msgbatch_expected":
		_, _ = fmt.Fprint(w, batch("msgbatch_expected"))
	case "GET " + base + "/msgbatch_unrelated":
		_, _ = fmt.Fprint(w, batch("msgbatch_unrelated"))
	case "GET " + base + "/msgbatch_expected/results", "GET " + base + "/msgbatch_unrelated/results":
		ids := p.ids
		if strings.Contains(r.URL.Path, "unrelated") {
			p.unexpectedResults++
			ids = []string{"unrelated-page-one", "unrelated-page-two", "unrelated-page-three"}
		}
		w.Header().Set("Content-Type", "application/x-jsonl")
		for i, id := range ids {
			if i == 2 {
				_, _ = fmt.Fprintf(w, `{"custom_id":%q,"result":{"type":"expired"}}`+"\n", id)
				continue
			}
			_, _ = fmt.Fprintf(w, `{"custom_id":%q,"result":{"type":"succeeded","message":{"id":%q,"type":"message","role":"assistant","model":"claude-haiku-5-5","stop_reason":"end_turn","usage":{"input_tokens":100,"output_tokens":20},"content":[{"type":"text","text":"{\"kind\":\"procedure\",\"warnings\":[]}"}]}}}`+"\n", id, "msg_"+id)
		}
	default:
		w.WriteHeader(http.StatusNotFound)
	}
}
