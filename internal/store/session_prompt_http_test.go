package store_test

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/nyashahama/ductdelta-app/internal/app"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/brain"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/llm"
	"github.com/nyashahama/ductdelta-app/internal/store"
	"github.com/nyashahama/ductdelta-app/internal/testkit"
)

func TestDiagnosticProviderKeepsTheOriginalAssetContext(t *testing.T) {
	ctx := t.Context()
	pg := testkit.StartPostgres(t)
	if err := store.MigrateUp(ctx, pg.OwnerDSN); err != nil {
		t.Fatal(err)
	}
	db := connectOwner(t, ctx, pg.OwnerDSN)
	f := seedServiceFixture(t, ctx, db, "Synthetic prompt")
	job, maker, model := uuidText(t, ctx, db), uuidText(t, ctx, db), uuidText(t, ctx, db)
	runSQL(t, ctx, db, "INSERT INTO manufacturers(id,name) VALUES($1,'Synthetic OEM')", maker)
	runSQL(t, ctx, db, "INSERT INTO equipment_models(id,manufacturer_id,family,model_pattern,kind) VALUES($1,$2,'Training family','DD','other')", model, maker)
	runSQL(t, ctx, db, "UPDATE assets SET equipment_model_id=$1 WHERE id=$2", model, f.asset)
	runSQL(t, ctx, db, "INSERT INTO document_models(tenant_id,document_id,equipment_model_id) VALUES($1,$2,$3)", f.tenant, f.doc, model)
	runSQL(t, ctx, db, "INSERT INTO fault_codes(tenant_id,document_id,page_id,code,meaning) VALUES($1,$2,$3,'E33','Display observation')", f.tenant, f.doc, f.page)
	runSQL(t, ctx, db, "INSERT INTO jobs(id,tenant_id,asset_id,created_by,assigned_to) VALUES($1,$2,$3,$4,$4)", job, f.tenant, f.asset, f.user)

	type block struct {
		Text  string
		Cache *struct{ Type string } `json:"cache_control"`
	}
	type request struct {
		System   []block
		Tools    []json.RawMessage
		Format   json.RawMessage `json:"output_config"`
		Messages []struct {
			Role    string
			Content []block
		}
	}
	frames := make(chan request, 8)
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req request
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			t.Error(err)
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		frames <- req
		card := `{"kind":"ask","title":"Observe display","instruction":"Describe the display.","safety":[],"citations":[],"hypotheses":[]}`
		if len(req.System) == 1 && strings.HasPrefix(req.System[0].Text, "Review one draft") {
			card = acceptedEvidenceReview
		} else if len(req.Messages) > 1 {
			card = fmt.Sprintf(`{"kind":"conclude","title":"Check","instruction":"Review with your lead.","safety":[],"hypotheses":[],"conclusion":{"cause":"Display observation","action":"Review source","confidence":0.8},"citations":[{"source":"page","id":%q,"claim":"Listed fault"}]}`, f.page)
		}
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = io.WriteString(w, retryStreamStart)
		_, _ = fmt.Fprintf(w, "event: content_block_start\ndata: {\"type\":\"content_block_start\",\"index\":0,\"content_block\":{\"type\":\"text\",\"text\":%q}}\n\n", card)
		_, _ = io.WriteString(w, "event: message_delta\ndata: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"end_turn\"},\"usage\":{\"output_tokens\":8}}\n\nevent: message_stop\ndata: {\"type\":\"message_stop\"}\n\n")
	}))
	defer provider.Close()
	opus, err := llm.NewAnthropicStepsAt(provider.URL, "synthetic", nil)
	if err != nil {
		t.Fatal(err)
	}
	pool, err := store.OpenPool(ctx, pg.AppDSN, 0, 4)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	service := app.NewDiagnosis(store.NewSessions(pool), brain.New(opus, nil), ctx, nil)
	tid, _ := domain.ParseTenantID(f.tenant)
	uid, _ := domain.ParseUserID(f.user)
	jid, _ := domain.ParseJobID(job)
	sid := domain.SessionID(uuid.Must(uuid.NewV7()))
	who := auth.Principal{TenantID: tid, UserID: uid, Role: auth.Tech}
	if _, err := service.Start(ctx, who, app.DiagnosisStart{ID: sid, JobID: jid, Symptom: "Display flashed twice"}); err != nil {
		t.Fatal(err)
	}
	service.Wait()
	if len(frames) != 2 {
		t.Fatalf("initial provider requests = %d", len(frames))
	}
	first := <-frames
	review := <-frames
	if len(review.Tools) != 0 || len(review.Messages) != 1 || len(review.Messages[0].Content) != 1 ||
		review.System[0].Cache != nil || !strings.Contains(string(review.Format), "observations_consistent") ||
		!strings.Contains(review.Messages[0].Content[0].Text, "Display flashed twice") {
		t.Fatalf("independent evidence review = %+v", review)
	}
	if len(first.Messages) != 1 || len(first.Messages[0].Content) != 2 {
		t.Fatalf("first provider input = %+v", first)
	}
	asset := first.Messages[0].Content[0]
	var snapshot struct {
		Count int    `json:"available_manual_count"`
		Units string `json:"unit_system"`
	}
	if err := json.Unmarshal([]byte(asset.Text), &snapshot); err != nil || snapshot.Count != 1 || snapshot.Units != "imperial" ||
		asset.Cache == nil || !strings.Contains(asset.Text, "E33") || !strings.Contains(asset.Text, "DD-Test") {
		t.Fatalf("provider did not receive the session-start asset snapshot: %s", asset.Text)
	}
	runSQL(t, ctx, db, "UPDATE assets SET model_text='Replacement unit' WHERE id=$1", f.asset)
	runSQL(t, ctx, db, "UPDATE tenants SET unit_system='metric' WHERE id=$1", f.tenant)
	runSQL(t, ctx, db, "DELETE FROM document_models WHERE tenant_id=$1", f.tenant)
	if _, err := service.Append(ctx, who, sid, domain.Event{ID: domain.EventID(uuid.Must(uuid.NewV7())), Kind: domain.EventAnswer, Payload: json.RawMessage(`{"v":1,"for_card_seq":2,"text":"Display stable"}`)}); err != nil {
		t.Fatal(err)
	}
	service.Wait()
	if len(frames) != 1 {
		t.Fatalf("subsequent provider requests = %d", len(frames))
	}
	next := <-frames
	if len(next.Messages) != 3 || len(next.Messages[0].Content) != 2 || next.Messages[0].Content[0].Text != asset.Text ||
		next.Messages[0].Content[1].Cache == nil || !strings.Contains(next.Messages[2].Content[0].Text, "Display stable") {
		t.Fatalf("second turn lost its frozen prefix or current observation: %+v", next)
	}
	result, err := service.Get(ctx, who, sid)
	if err != nil {
		t.Fatal(err)
	}
	var emitted domain.StepCardPayload
	if err := json.Unmarshal(result.Events[len(result.Events)-1].Payload, &emitted); err != nil ||
		emitted.Card.Kind != domain.StepAsk || !emitted.Validation.UnverifiedClaims || !emitted.Validation.Escalation {
		t.Fatalf("a page never retrieved by the model authorized its conclusion: %+v (%v)", emitted, err)
	}
}
