package embed

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestVoyageRetriesOnlyTransientResponses(t *testing.T) {
	for _, tc := range []struct {
		name     string
		statuses []int
	}{
		{"transient_then_success", []int{429, 502, 408, 200}},
		{"retry_limit", []int{503, 502, 500, 504}},
		{"definitive_error", []int{400}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var attempts atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				index := int(attempts.Add(1)) - 1
				if index >= len(tc.statuses) {
					t.Error("unexpected additional request")
					w.WriteHeader(400)
					return
				}
				var body embeddingRequest
				err := json.NewDecoder(r.Body).Decode(&body)
				if err != nil || r.Method != "POST" || r.URL.Path != "/v1/embeddings" ||
					r.Header.Get("Authorization") != "Bearer synthetic" || r.Header.Get("Content-Type") != "application/json" ||
					body != (embeddingRequest{Input: "synthetic text", Model: "voyage-3-large", InputType: Document, Dimensions: 1024}) {
					t.Errorf("invalid embedding request on attempt %d", index+1)
				}
				w.WriteHeader(tc.statuses[index])
				if tc.statuses[index] == 200 {
					values := make([]float32, Dimensions)
					values[0] = 1
					_ = json.NewEncoder(w).Encode(map[string]any{"data": []any{map[string]any{"embedding": values, "index": 0}}})
				}
			}))
			defer server.Close()
			client, err := NewVoyage(server.URL, "synthetic", server.Client())
			if err != nil {
				t.Fatal(err)
			}
			vector, err := client.Embed(t.Context(), "synthetic text", Document)
			wantStatus := tc.statuses[len(tc.statuses)-1]
			if wantStatus == 200 {
				if err != nil || len(vector) != Dimensions || vector[0] != 1 {
					t.Fatalf("vector length = %d, error = %v", len(vector), err)
				}
			} else if err == nil || !strings.Contains(err.Error(), fmt.Sprintf("HTTP %d", wantStatus)) {
				t.Fatalf("expected HTTP %d, got %v", wantStatus, err)
			}
			if got := int(attempts.Load()); got != len(tc.statuses) {
				t.Fatalf("attempts = %d, want %d", got, len(tc.statuses))
			}
		})
	}
}

func TestVoyageRejectsRedirect(t *testing.T) {
	target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		t.Error("redirect sent embedding data to another origin")
		w.WriteHeader(400)
	}))
	defer target.Close()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, target.URL, http.StatusPermanentRedirect)
	}))
	defer server.Close()
	client, err := NewVoyage(server.URL, "synthetic", server.Client())
	if err != nil {
		t.Fatal(err)
	}
	_, err = client.Embed(t.Context(), "synthetic text", Document)
	if err == nil || !strings.Contains(err.Error(), "HTTP 308") {
		t.Fatalf("redirect result = %v", err)
	}
}

func TestVoyageQueryLeavesTimeForSearchFallback(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.Copy(io.Discard, r.Body)
		w.WriteHeader(200)
		w.(http.Flusher).Flush()
		select {
		case <-r.Context().Done():
		case <-time.After(2 * time.Second):
			t.Error("client did not cancel the request")
		}
	}))
	defer server.Close()
	client, err := NewVoyage(server.URL, "synthetic", server.Client())
	if err != nil {
		t.Fatal(err)
	}
	search, cancel := context.WithTimeout(t.Context(), time.Second)
	defer cancel()
	_, err = client.Embed(search, "synthetic text", Query)
	if !errors.Is(err, context.DeadlineExceeded) || search.Err() != nil {
		t.Fatalf("query embedding error = %v, search context = %v", err, search.Err())
	}
}

func TestVoyageRetryAfterBeyondBudgetReturnsExplicitThrottle(t *testing.T) {
	var attempts atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		attempts.Add(1)
		w.Header().Set("Retry-After", "30")
		w.WriteHeader(http.StatusTooManyRequests)
	}))
	defer server.Close()
	client, err := NewVoyage(server.URL, "synthetic", server.Client())
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), time.Second)
	defer cancel()
	_, err = client.Embed(ctx, "synthetic text", Document)
	if err == nil || !strings.Contains(err.Error(), "HTTP 429") || ctx.Err() != nil || attempts.Load() != 1 {
		t.Fatalf("throttle result = %v, context = %v, attempts = %d", err, ctx.Err(), attempts.Load())
	}
}

func TestVoyageHonorsRetryAfterBeforeReplaying(t *testing.T) {
	notBefore := time.Now().Add(2 * time.Second).Truncate(time.Second).UTC()
	var attempts atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		if attempts.Add(1) == 1 {
			w.Header().Set("Retry-After", notBefore.Format(http.TimeFormat))
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		if time.Now().Before(notBefore) {
			t.Error("request replayed before the provider's Retry-After time")
		}
		w.WriteHeader(http.StatusBadRequest)
	}))
	defer server.Close()
	client, err := NewVoyage(server.URL, "synthetic", server.Client())
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 4*time.Second)
	defer cancel()
	_, err = client.Embed(ctx, "synthetic text", Document)
	if err == nil || !strings.Contains(err.Error(), "HTTP 400") || attempts.Load() != 2 {
		t.Fatalf("retry result = %v, attempts = %d", err, attempts.Load())
	}
}

type embeddingTransport func(*http.Request) (*http.Response, error)

func (f embeddingTransport) RoundTrip(req *http.Request) (*http.Response, error) { return f(req) }

func TestVoyageReplaysBodyAfterTransportInterruption(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body embeddingRequest
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body.Input != "synthetic text" {
			t.Errorf("replayed request lost its body: %v", err)
		}
		w.WriteHeader(http.StatusBadRequest)
	}))
	defer server.Close()
	var attempts atomic.Int32
	httpClient := server.Client()
	transport := httpClient.Transport
	httpClient.Transport = embeddingTransport(func(req *http.Request) (*http.Response, error) {
		if attempts.Add(1) == 1 {
			_ = req.Body.Close()
			return nil, io.ErrUnexpectedEOF
		}
		return transport.RoundTrip(req)
	})
	client, err := NewVoyage(server.URL, "synthetic", httpClient)
	if err != nil {
		t.Fatal(err)
	}
	_, err = client.Embed(t.Context(), "synthetic text", Document)
	if err == nil || !strings.Contains(err.Error(), "HTTP 400") || attempts.Load() != 2 {
		t.Fatalf("transport retry result = %v, attempts = %d", err, attempts.Load())
	}
}
