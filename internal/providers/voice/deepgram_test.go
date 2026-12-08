package voice

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestDeepgramUploadsValidatedAudioAndReadsConfidence(t *testing.T) {
	status := 200
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/listen" || r.Method != "POST" || r.Header.Get("Authorization") != "Token synthetic" || r.Header.Get("Content-Type") != "audio/wav" || r.URL.Query().Get("model") != "nova-3" || len(r.URL.Query()["keyterm"]) < 2 {
			t.Error("invalid transcription request")
		}
		b, _ := io.ReadAll(r.Body)
		if string(b) != "synthetic audio" {
			t.Error("missing audio")
		}
		w.WriteHeader(status)
		_, _ = io.WriteString(w, `{"results":{"channels":[{"alternatives":[{"transcript":"Supply fan noise","confidence":0.91}]}]}}`)
	}))
	defer srv.Close()
	d := NewDeepgram("synthetic")
	d.endpoint = srv.URL
	d.client = srv.Client()
	got, err := d.Transcribe(context.Background(), "audio/wav", []byte("synthetic audio"))
	if err != nil || got.Text != "Supply fan noise" || got.Confidence != 0.91 {
		t.Fatal(got, err)
	}
	status = 503
	if _, err := d.Transcribe(context.Background(), "audio/wav", []byte("synthetic audio")); err == nil {
		t.Fatal("provider outage accepted")
	}
}
