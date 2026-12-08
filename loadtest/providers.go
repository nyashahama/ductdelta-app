package main

import (
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/nyashahama/ductdelta-app/internal/providers/embed"
	"github.com/nyashahama/ductdelta-app/internal/store/loadseed"
)

func providerMux() *http.ServeMux {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /readyz", func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusNoContent) })
	mux.HandleFunc("POST /v1/embeddings", fixtureEmbedding)
	mux.HandleFunc("POST /v1/messages", fixtureMessage)
	return mux
}

func fixtureEmbedding(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Text       string `json:"input"`
		Dimensions int    `json:"output_dimension"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 256<<10)).Decode(&input); err != nil || input.Dimensions != embed.Dimensions || input.Text == "" {
		http.Error(w, "invalid synthetic embedding request", http.StatusBadRequest)
		return
	}
	index := 0
	for i, topic := range loadseed.Topics {
		if strings.Contains(strings.ToLower(input.Text), topic) {
			index = i
			break
		}
	}
	vector := loadseed.Vector(index, 20261208+uint64(index)) // #nosec G115 -- Index is zero or a slice index.
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{"data": []map[string]any{{"index": 0, "embedding": vector}}})
}

func fixtureMessage(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Stream bool `json:"stream"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8<<20)).Decode(&input); err != nil || !input.Stream {
		http.Error(w, "invalid synthetic diagnostic request", http.StatusBadRequest)
		return
	}
	delay := time.NewTimer(200 * time.Millisecond)
	defer delay.Stop()
	select {
	case <-r.Context().Done():
		return
	case <-delay.C:
	}
	w.Header().Set("Content-Type", "text/event-stream")
	_, _ = io.WriteString(w, diagnosticResponse)
}

const diagnosticResponse = `event: message_start
data: {"type":"message_start","message":{"id":"synthetic-load","type":"message","role":"assistant","model":"claude-opus-5-5","content":[],"stop_reason":null,"usage":{"input_tokens":10,"output_tokens":0}}}

event: content_block_start
data: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}

event: content_block_delta
data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"{\"kind\":\"ask\",\"title\":\"Synthetic provider observation\",\"instruction\":\"Describe the symptom.\",\"safety\":[],\"citations\":[],\"hypotheses\":[]}"}}

event: content_block_stop
data: {"type":"content_block_stop","index":0}

event: message_delta
data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":15}}

event: message_stop
data: {"type":"message_stop"}

`
