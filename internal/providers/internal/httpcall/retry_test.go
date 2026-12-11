package httpcall

import (
	"bytes"
	"io"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"
)

// A provider asking for a long wait gets its response back rather than a
// worker parked for as long as the provider likes.
func TestDoReturnsInsteadOfWaitingPastTheRetryCap(t *testing.T) {
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		calls.Add(1)
		w.Header().Set("Retry-After", "86400")
		w.WriteHeader(http.StatusTooManyRequests)
	}))
	defer server.Close()
	body := []byte("{}")
	req, err := http.NewRequest(http.MethodPost, server.URL, bytes.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	req.GetBody = func() (io.ReadCloser, error) { return io.NopCloser(bytes.NewReader(body)), nil }
	done := make(chan *http.Response, 1)
	go func() {
		res, err := Do(server.Client(), req, 3, time.Millisecond) //nolint:bodyclose // closed by the receiver below
		if err != nil {
			t.Error(err)
		}
		done <- res
	}()
	select {
	case res := <-done:
		if res == nil || res.StatusCode != http.StatusTooManyRequests || calls.Load() != 1 {
			t.Fatalf("response = %v after %d calls", res, calls.Load())
		}
		_ = res.Body.Close()
	case <-time.After(5 * time.Second):
		t.Fatal("Do waited for the provider's day-long Retry-After")
	}
}
