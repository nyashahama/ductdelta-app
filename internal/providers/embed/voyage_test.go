package embed

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestVoyageEmbedding(t *testing.T) {
	for _, size := range []int{1024, 1023} {
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			var req embeddingRequest
			if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
				t.Error(err)
			}
			if r.URL.Path != "/v1/embeddings" || r.Header.Get("Authorization") != "Bearer synthetic" ||
				req.Model != "voyage-3-large" || req.InputType != Query || req.Input != "manual" {
				t.Errorf("unexpected Voyage request: %v", req)
			}
			values := make([]float32, size)
			values[0] = 1
			_ = json.NewEncoder(w).Encode(map[string]any{"data": []any{map[string]any{"embedding": values, "index": 0}}})
		}))
		client, err := NewVoyage(server.URL, "synthetic", server.Client())
		if err != nil {
			t.Fatal(err)
		}
		vector, err := client.Embed(t.Context(), "manual", Query)
		server.Close()
		if size == 1024 && (err != nil || len(vector) != size || vector[0] != 1) {
			t.Fatalf("valid vector length = %d, error = %v", len(vector), err)
		}
		if size != 1024 && err == nil {
			t.Fatal("accepted incompatible dimensions")
		}
	}
}
