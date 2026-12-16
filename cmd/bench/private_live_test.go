package main

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/llm"
	"github.com/nyashahama/ductdelta-app/internal/providers/embed"
)

type localEmbedder func(context.Context, string, string) ([]float32, error)

func (f localEmbedder) Embed(ctx context.Context, text, kind string) ([]float32, error) {
	return f(ctx, text, kind)
}

func TestPrivateCorpusUsesProductionHybridSearchAndPageImages(t *testing.T) {
	const targetText = "Check actuator linkage for disconnected arms."
	const distractorText = "Compressor coolant temperature varies by mode."
	const query = "Damper movement"
	const privateImage = "synthetic image bytes"
	const caseLabel = "evaluation-case-hidden-answer"
	nameplate := "Trainer model A " + strings.Repeat("Ω", 100) + " second label"
	var queryCalls, docCalls int
	embedder := &benchEmbedder{provider: localEmbedder(func(_ context.Context, input, kind string) ([]float32, error) {
		vector := make([]float32, embed.Dimensions)
		switch {
		case kind == embed.Document && input == targetText:
			docCalls++
			vector[0] = 1
		case kind == embed.Document && input == distractorText:
			docCalls++
			vector[1] = 1
		case kind == embed.Query && input == query:
			queryCalls++
			vector[0] = 1
		default:
			t.Fatalf("unexpected embedding input kind %q or text", kind)
		}
		return vector, nil
	})}
	images := make(benchmarkImages)
	var winner string
	model := localWireModel(func(ctx context.Context, req llm.TurnRequest) (llm.TurnResult, error) {
		last := req.Messages[len(req.Messages)-1]
		switch {
		case len(last.Tools) == 0:
			var snapshot struct {
				Source  string
				Manuals int `json:"available_manual_count"`
			}
			prefix := req.Messages[0].Text
			if strings.Contains(prefix, caseLabel) {
				t.Fatal("private case identifier leaked into the diagnostic prompt")
			}
			if json.Unmarshal([]byte(prefix), &snapshot) != nil || snapshot.Source != "session_start" ||
				snapshot.Manuals != 2 || !strings.Contains(prefix, "Trainer model A") || strings.Contains(prefix, "Debris in track") ||
				!strings.Contains(last.Text, nameplate) {
				t.Fatal("private benchmark skipped the production session snapshot or lost its supplied evidence")
			}
			return llm.TurnResult{Calls: []llm.ToolCall{{ID: "search", Name: "search_manual", Input: json.RawMessage(`{"query":"Damper movement"}`)}}}, nil
		case last.Tools[0].ID == "search":
			var body struct{ Hits []domain.PageHit }
			if err := json.Unmarshal([]byte(last.Tools[0].Text), &body); err != nil || len(body.Hits) != 2 || body.Hits[0].Title != "Trainer service guide" {
				t.Fatalf("hybrid results = %+v, %v", body, err)
			}
			winner = body.Hits[0].PageID.String()
			input, err := json.Marshal(map[string][]string{"page_ids": {winner}})
			return llm.TurnResult{Calls: []llm.ToolCall{{ID: "read", Name: "read_pages", Input: input}}}, err
		}
		keys := last.Tools[0].ImageKeys
		if len(keys) != 1 {
			t.Fatalf("wiring page returned %d images", len(keys))
		}
		mime, image, err := images.read(ctx, req.Identity, keys[0])
		if err != nil || mime != "image/png" || string(image) != privateImage {
			t.Fatalf("unexpected page image: %s, %v", mime, err)
		}
		if _, _, err := images.read(ctx, llm.StepIdentity{UserID: req.Identity.UserID}, keys[0]); !errors.Is(err, domain.ErrNotFound) {
			t.Fatal("image opened without the fixture tenant")
		}
		card := domain.StepCard{Kind: domain.StepConclude, Title: "Review findings", Instruction: "Review the result with your lead.",
			Conclusion: &domain.Conclusion{Cause: "Damper linkage disconnected", Action: "Review source", Confidence: .8},
			Citations:  []domain.Citation{{Source: domain.SourcePage, ID: winner, Claim: targetText}}}
		data, err := scenarioOutput(card)
		return llm.TurnResult{Output: data, Usage: llm.TurnUsage{Model: "synthetic", InputTokens: 10, OutputTokens: 10, CostUSD: .0002}}, err
	})
	run := startLiveBench(t, model, 25, embedder)
	s := scenario{ID: caseLabel, Symptom: "Supply does not respond."}
	c := privateCase{Nameplate: nameplate, Pages: []sourcePage{{ID: "relevant", Title: "Trainer service guide", Number: 2, Kind: "wiring", text: targetText, image: []byte(privateImage)},
		{ID: "other", Title: "Distractor", Number: 3, Kind: "spec", text: distractorText}},
		PriorFixes: []sourceFix{{ID: "held-fix", Symptom: "Damper movement was restricted", Cause: "Debris in track", Action: "Removed debris", Outcome: "held"}}}
	unit := run.seedPrivateCase(t, s, c, images)
	empty := run.seedPrivateCase(t, scenario{ID: "empty-case", Symptom: "Supply does not respond."}, privateCase{Nameplate: "Trainer model B"}, images)
	got, _, err := run.evaluate(t.Context(), s, unit, 1)
	assessment := assessLive(expectation{ID: s.ID, MaxSteps: 1, SourceID: "relevant", Tool: "search_manual"}, got, unit)
	if err != nil || docCalls != 2 || queryCalls != 1 || len(assessment.Problems) != 0 || len(assessment.Citations) != 1 || assessment.Citations[0].Evidence != targetText {
		t.Fatalf("private benchmark: %d document calls, %d query calls, assessment %+v, error %v", docCalls, queryCalls, assessment, err)
	}
	if foreign, err := run.retrieval.Call(t.Context(), empty.tenant, empty.context, llm.ToolCall{Name: "search_manual", Input: json.RawMessage(`{"query":"Damper movement"}`)}); err != nil || len(foreign.Sources) != 0 {
		t.Fatal("sources from another fixture tenant appeared in empty corpus")
	}
	if prior, err := run.retrieval.Call(t.Context(), unit.tenant, unit.context, llm.ToolCall{Name: "search_prior_fixes", Input: json.RawMessage(`{"query":"Damper movement"}`)}); err != nil || len(prior.Sources) != 1 || !strings.Contains(prior.Text, "Debris in track") {
		t.Fatal("independent prior fix was not available through production retrieval")
	}
}

func TestPrivateVoyageBudgetReservesEachRetryAttempt(t *testing.T) {
	calls := make(chan struct{}, 4)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		calls <- struct{}{}
		w.WriteHeader(http.StatusServiceUnavailable)
	}))
	defer server.Close()
	budget := &voyageBudget{transport: server.Client().Transport, ceiling: voyageAttemptMicroUSD}
	voyage, err := embed.NewVoyage(server.URL, "synthetic", &http.Client{Transport: budget})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := voyage.Embed(t.Context(), "synthetic", embed.Document); !errors.Is(err, errVoyageBudget) {
		t.Fatalf("retry did not stop at its spending ceiling: %v", err)
	}
	if len(calls) != 1 || budget.reserved != budget.ceiling {
		t.Fatalf("embedding budget allowed %d HTTP requests and reserved %d", len(calls), budget.reserved)
	}
}
