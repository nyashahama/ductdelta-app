package store_test

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"image/png"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/nyashahama/ductdelta-app/internal/llm"
	"github.com/nyashahama/ductdelta-app/internal/providers/embed"
)

func TestLiveManualIngest(t *testing.T) {
	if os.Getenv("DUCTDELTA_RUN_LIVE_INGEST") != "1" {
		t.Skip("run just ingest-live to exercise the configured providers")
	}
	anthropicKey, voyageKey := os.Getenv("ANTHROPIC_API_KEY"), os.Getenv("VOYAGE_API_KEY")
	if anthropicKey == "" || voyageKey == "" {
		t.Fatal("ANTHROPIC_API_KEY and VOYAGE_API_KEY are required")
	}
	verifyProviderManual(t, "https://api.anthropic.com", anthropicKey, "https://api.voyageai.com", voyageKey)
}

func TestManualIngestFromProviderResponses(t *testing.T) {
	mux := http.NewServeMux()
	var messages, embeddings atomic.Int32
	mux.HandleFunc("POST /v1/messages", func(w http.ResponseWriter, r *http.Request) {
		var request struct {
			Messages []struct {
				Content []struct {
					Type, Text string
					Source     struct{ Data []byte }
				}
			}
			System []struct{ Text string }
		}
		if err := json.NewDecoder(r.Body).Decode(&request); err != nil || len(request.Messages) != 1 ||
			len(request.Messages[0].Content) != 2 || request.Messages[0].Content[0].Type != "image" ||
			!strings.Contains(request.Messages[0].Content[1].Text, "E33") || len(request.System) != 1 {
			t.Error("expected rendered manual image and fault-table text in the Anthropic request")
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		if _, err := png.DecodeConfig(bytes.NewReader(request.Messages[0].Content[0].Source.Data)); err != nil {
			t.Error("Anthropic request included an invalid page PNG")
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		messages.Add(1)
		output := `{"kind":"fault_table","warnings":[]}`
		if strings.HasPrefix(request.System[0].Text, "Extract") {
			output = `{"rows":[{"code":"E33","meaning":"Training sensor missing","probable_causes":["Missing training connector"]}]}`
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"id": "msg_training", "type": "message", "role": "assistant", "model": "claude-haiku-5-5", "stop_reason": "end_turn",
			"usage": map[string]int{"input_tokens": 100, "output_tokens": 20},
			"content": []map[string]string{
				{"type": "thinking", "thinking": "", "signature": "synthetic"},
				{"type": "text", "text": output},
			},
		})
	})
	mux.HandleFunc("POST /v1/embeddings", func(w http.ResponseWriter, r *http.Request) {
		var request struct {
			Input string
			Type  string `json:"input_type"`
		}
		if err := json.NewDecoder(r.Body).Decode(&request); err != nil || request.Type != embed.Document || !strings.Contains(request.Input, "E33") {
			t.Error("expected extracted manual text in the Voyage document request")
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		embeddings.Add(1)
		values := make([]float32, embed.Dimensions)
		values[3] = 1
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{"data": []any{map[string]any{"index": 0, "embedding": values}}})
	})
	provider := httptest.NewServer(mux)
	defer provider.Close()
	verifyProviderManual(t, provider.URL, "synthetic", provider.URL, "synthetic")
	if messages.Load() != 2 || embeddings.Load() != 1 {
		t.Fatalf("got %d extraction requests and %d embedding requests", messages.Load(), embeddings.Load())
	}
}

func verifyProviderManual(t *testing.T, anthropicOrigin, anthropicKey, voyageOrigin, voyageKey string) {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 3*time.Minute)
	defer cancel()
	analyzer, err := llm.NewManualAnalyzer(anthropicOrigin, anthropicKey, ingestClient(2))
	if err != nil {
		t.Fatal(err)
	}
	embedder, err := embed.NewVoyage(voyageOrigin, voyageKey, ingestClient(1))
	if err != nil {
		t.Fatal(err)
	}
	lines := []string{
		"Synthetic training controller: fault code table",
		"Code | Meaning | Probable cause",
		"E33 | Training sensor missing | Missing training connector",
		"E34 | Training label missing | Missing training label",
		"E35 | Training display offline | Disconnected training display",
	}
	db := ingestManual(t, ctx, scaleManualPDF(1, lines), 1, analyzer, embedder)
	var dimensions, settled int
	var faultFound bool
	var cost float64
	err = db.QueryRow(ctx, `SELECT vector_dims(p.embedding),
		EXISTS (SELECT FROM fault_codes f WHERE f.page_id=p.id AND f.tenant_id=p.tenant_id AND upper(f.code)='E33'),
		(SELECT count(DISTINCT purpose) FROM llm_calls WHERE tenant_id=p.tenant_id
		 AND purpose IN ('classify_page','extract_page') AND input_tokens>0 AND output_tokens>0),
		(SELECT coalesce(sum(cost_usd),0) FROM llm_calls WHERE tenant_id=p.tenant_id)
		FROM pages p WHERE p.tenant_id=$1 AND p.document_id=$2 AND p.number=1 AND p.kind='fault_table'
		AND p.text_source='pdf' AND p.image_key IS NOT NULL`, libraryTenant, libraryDoc1).Scan(&dimensions, &faultFound, &settled, &cost)
	if err != nil || dimensions != embed.Dimensions || !faultFound || settled != 2 || cost <= 0 {
		t.Fatalf("manual provider result: dimensions=%d E33=%t settled_purposes=%d cost_usd=%f err=%v", dimensions, faultFound, settled, cost, err)
	}
	t.Logf("verified synthetic PDF, extracted E33, %d-dimensional embedding and %d settled Haiku purposes (logged cost $%.6f)", dimensions, settled, cost)
}

// Bound attempts at the transport so River jobs and provider retries share the limit.
type ingestRequests struct {
	remaining atomic.Int32
}

func ingestClient(limit int32) *http.Client {
	requests := &ingestRequests{}
	requests.remaining.Store(limit)
	return &http.Client{
		Transport:     requests,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
}

func (c *ingestRequests) RoundTrip(r *http.Request) (*http.Response, error) {
	if c.remaining.Add(-1) < 0 {
		if r.Body != nil {
			_ = r.Body.Close()
		}
		return nil, errors.New("manual ingestion probe request limit reached")
	}
	return http.DefaultTransport.RoundTrip(r)
}

func TestManualProbeLimitsProviderRetries(t *testing.T) {
	var dispatched atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		dispatched.Add(1)
		w.WriteHeader(http.StatusServiceUnavailable)
	}))
	defer server.Close()
	client, err := embed.NewVoyage(server.URL, "synthetic", ingestClient(1))
	if err != nil {
		t.Fatal(err)
	}
	_, err = client.Embed(t.Context(), "Synthetic controller", embed.Document)
	if err == nil || dispatched.Load() != 1 {
		t.Fatalf("one authorized Voyage attempt dispatched %d requests (error %v)", dispatched.Load(), err)
	}
}
