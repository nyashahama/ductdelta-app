package llm

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/anthropics/anthropic-sdk-go"
	"github.com/anthropics/anthropic-sdk-go/option"
)

const streamStart = "event: message_start\ndata: {\"type\":\"message_start\",\"message\":{\"id\":\"fixture\",\"type\":\"message\",\"role\":\"assistant\",\"model\":\"claude-opus-5-5\",\"content\":[],\"usage\":{\"input_tokens\":20,\"output_tokens\":1}}}\n\n"
const streamTextBlock = "event: content_block_start\ndata: {\"type\":\"content_block_start\",\"index\":0,\"content_block\":{\"type\":\"text\",\"text\":\"\"}}\n\n"
const streamText = "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"text_delta\",\"text\":\"x\"}}\n\n"
const streamStop = "event: message_delta\ndata: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"end_turn\"},\"usage\":{\"output_tokens\":8}}\n\nevent: message_stop\ndata: {\"type\":\"message_stop\"}\n\n"

func TestDiagnosticMessagesRequireProgress(t *testing.T) {
	for _, tc := range []struct {
		name string
		run  func(http.ResponseWriter, *http.Request)
		want string
	}{
		{"no headers", func(_ http.ResponseWriter, r *http.Request) { <-r.Context().Done() }, ""},
		{"pings without content", func(w http.ResponseWriter, r *http.Request) {
			flushDiagnostic(w, streamStart)
			pings := time.NewTicker(15 * time.Millisecond)
			defer pings.Stop()
			for {
				select {
				case <-r.Context().Done():
					return
				case <-pings.C:
					flushDiagnostic(w, "event: ping\ndata: {\"type\":\"ping\"}\n\n")
				}
			}
		}, ""},
		{"incremental content, then stop", func(w http.ResponseWriter, r *http.Request) {
			flushDiagnostic(w, streamStart+streamTextBlock)
			for range 6 {
				time.Sleep(40 * time.Millisecond)
				flushDiagnostic(w, streamText)
			}
			flushDiagnostic(w, streamStop)
			<-r.Context().Done()
		}, "xxxxxx"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.Header().Set("Content-Type", "text/event-stream")
				_, _ = io.Copy(io.Discard, r.Body)
				tc.run(w, r)
			}))
			defer server.Close()
			model := AnthropicSteps{client: anthropic.NewClient(option.WithoutEnvironmentDefaults(), option.WithAPIKey("synthetic"),
				option.WithMaxRetries(0), option.WithBaseURL(server.URL)), idleTimeout: 150 * time.Millisecond}
			ctx, cancel := context.WithTimeout(t.Context(), 600*time.Millisecond)
			defer cancel()
			got, err := model.Turn(ctx, TurnRequest{Messages: []TurnMessage{{Role: "user", Text: "Fixture"}}})
			if tc.want == "" {
				if err == nil || errors.Is(err, context.DeadlineExceeded) || ctx.Err() != nil || got.Usage.Model != "" {
					t.Fatalf("stream should time out before caller deadline without settling: %+v, %v", got, err)
				}
			} else if err != nil || string(got.Output) != tc.want || got.Usage.OutputTokens != 8 {
				t.Fatalf("complete progressive stream = %+v, %v", got, err)
			}
		})
	}
}

func flushDiagnostic(w http.ResponseWriter, data string) {
	_, _ = io.WriteString(w, data)
	_ = http.NewResponseController(w).Flush()
}

// Cancellation interrupts a live HTTP read and does not become a retry signal.
func TestDiagnosticStreamCallerCancellation(t *testing.T) {
	started := make(chan struct{})
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = io.Copy(io.Discard, r.Body)
		flushDiagnostic(w, streamStart)
		close(started)
		<-r.Context().Done()
	}))
	defer server.Close()
	model := AnthropicSteps{client: anthropic.NewClient(option.WithoutEnvironmentDefaults(), option.WithAPIKey("synthetic"),
		option.WithMaxRetries(0), option.WithBaseURL(server.URL))}
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	go func() {
		select {
		case <-started:
			cancel()
		case <-ctx.Done():
		}
	}()
	got, err := model.Turn(ctx, TurnRequest{Messages: []TurnMessage{{Role: "user", Text: "Fixture"}}})
	if _, retry := StepRetryDelay(err); !errors.Is(err, context.Canceled) || retry || got.Usage.Model != "" {
		t.Fatalf("canceled stream = %+v, %v, retry=%t", got, err, retry)
	}
}
