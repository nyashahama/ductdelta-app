package voice

import (
	"context"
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

const fixtureAudio = "synthetic audio"
const fixtureTranscript = `{"results":{"channels":[{"alternatives":[{"transcript":"Supply fan noise","confidence":0.91}]}]}}`

func TestDeepgramPreservesRequestAndPrivacyOnRetries(t *testing.T) {
	for _, tc := range []struct {
		name     string
		statuses []int
	}{
		{"transient_then_success", []int{429, 503, 200}},
		{"retry_limit", []int{502, 503, 503}},
		{"definitive_error", []int{403}},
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
				q := r.URL.Query()
				if r.URL.Path != "/v1/listen" || r.Method != "POST" || r.Header.Get("Authorization") != "Token synthetic" ||
					r.Header.Get("Content-Type") != "audio/wav" || q.Get("model") != "nova-3" ||
					q.Get("mip_opt_out") != "true" || q.Get("redact_usage") != "true" || len(q["keyterm"]) < 2 {
					t.Error("missing request or privacy parameters")
				}
				body, err := io.ReadAll(r.Body)
				if err != nil || string(body) != fixtureAudio {
					t.Errorf("audio body changed on attempt %d", index+1)
				}
				w.WriteHeader(tc.statuses[index])
				if tc.statuses[index] == 200 {
					_, _ = io.WriteString(w, fixtureTranscript)
				}
			}))
			defer server.Close()
			d := NewDeepgram("synthetic")
			d.endpoint = server.URL
			got, err := d.Transcribe(t.Context(), "audio/wav", []byte(fixtureAudio))
			wantStatus := tc.statuses[len(tc.statuses)-1]
			if wantStatus == 200 {
				if err != nil || got.Text != "Supply fan noise" || got.Confidence != .91 {
					t.Fatalf("transcription = %+v, %v", got, err)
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

func TestDeepgramRejectsRedirect(t *testing.T) {
	target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		t.Error("redirect sent voice data to another origin")
		w.WriteHeader(400)
	}))
	defer target.Close()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, target.URL, http.StatusTemporaryRedirect)
	}))
	defer server.Close()
	d := NewDeepgram("synthetic")
	d.endpoint, d.client = server.URL, server.Client()
	_, err := d.Transcribe(t.Context(), "audio/wav", []byte(fixtureAudio))
	if err == nil || !strings.Contains(err.Error(), "HTTP 307") {
		t.Fatalf("redirect result = %v", err)
	}
}

func TestDeepgramCancellationStopsFurtherAttempts(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	seen := make(chan struct{}, 1)
	var attempts atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		attempts.Add(1)
		_, _ = io.Copy(io.Discard, r.Body)
		seen <- struct{}{}
		select {
		case <-r.Context().Done():
		case <-time.After(2 * time.Second):
			t.Error("client did not cancel the request")
		}
	}))
	defer server.Close()
	d := NewDeepgram("synthetic")
	d.endpoint = server.URL
	go func() {
		select {
		case <-seen:
			cancel()
		case <-t.Context().Done():
		}
	}()
	ctx, stop := context.WithTimeout(ctx, time.Second)
	defer stop()
	_, err := d.Transcribe(ctx, "audio/wav", []byte(fixtureAudio))
	if !errors.Is(err, context.Canceled) || attempts.Load() != 1 {
		t.Fatalf("cancellation result = %v, attempts = %d", err, attempts.Load())
	}
}
