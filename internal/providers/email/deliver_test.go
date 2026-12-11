package email

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/nyashahama/ductdelta-app/internal/domain"
)

func TestPostmarkCorrelatesAndDistinguishesAnUnknownSend(t *testing.T) {
	var requestCount atomic.Int32
	message := domain.EmailMessage{IdempotencyKey: "invite:synthetic", To: "example@example.test"}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Metadata   map[string]string
			TrackOpens bool
			TrackLinks string
			To         string
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Error(err)
		}
		if r.URL.Path != "/email" || r.Header.Get("X-Postmark-Server-Token") != "synthetic" ||
			r.Header.Get("Idempotency-Key") != "" || body.Metadata["ductdelta_ref"] != DeliveryReference(message.IdempotencyKey) ||
			body.To != message.To || body.TrackOpens || body.TrackLinks != "None" {
			t.Errorf("unexpected Postmark request: method %s, path %s, body %+v", r.Method, r.URL.Path, body)
		}
		switch requestCount.Add(1) {
		case 1:
			_, _ = w.Write([]byte(`{"ErrorCode":0,"MessageID":"synthetic-provider-id"}`))
		case 2:
			w.WriteHeader(http.StatusServiceUnavailable)
		default:
			w.WriteHeader(http.StatusTooManyRequests)
		}
	}))
	defer server.Close()
	s := &postmarkSender{client: server.Client(), endpoint: server.URL + "/email", key: "synthetic", from: "send@example.test"}
	if id, err := s.SendReceipt(t.Context(), message, Body{Subject: "Synthetic"}); id != "synthetic-provider-id" || err != nil {
		t.Fatalf("receipt = %q, %v", id, err)
	}
	if _, err := s.SendReceipt(t.Context(), message, Body{}); !errors.Is(err, ErrAmbiguousSend) {
		t.Fatalf("provider 503 = %v", err)
	}
	if _, err := s.SendReceipt(t.Context(), message, Body{}); !errors.Is(err, ErrRetryableSend) {
		t.Fatalf("provider 429 = %v", err)
	}
}

func TestSESDisablesWireRetriesAndTagsMessage(t *testing.T) {
	var requestCount atomic.Int32
	message := domain.EmailMessage{IdempotencyKey: "sign-in:synthetic", To: "example@example.test"}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			ConfigurationSetName   string
			ConfigurationOverrides struct {
				Tracking struct{ ClickTrackingEnabled, OpenTrackingEnabled string }
			}
			EmailTags []struct{ Name, Value string }
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Error(err)
		}
		if r.URL.Path != "/v2/email/outbound-emails" || !strings.Contains(r.Header.Get("Authorization"), "AWS4-HMAC-SHA256") ||
			body.ConfigurationSetName != "send-events" || body.ConfigurationOverrides.Tracking.ClickTrackingEnabled != "DISABLED" ||
			body.ConfigurationOverrides.Tracking.OpenTrackingEnabled != "DISABLED" || len(body.EmailTags) != 1 ||
			body.EmailTags[0].Name != "ductdelta_ref" || body.EmailTags[0].Value != DeliveryReference(message.IdempotencyKey) {
			t.Errorf("unexpected SES request %s %+v", r.URL.Path, body)
		}
		w.Header().Set("Content-Type", "application/json")
		if requestCount.Add(1) == 1 {
			w.WriteHeader(http.StatusServiceUnavailable)
			_, _ = w.Write([]byte(`{"message":"simulated unknown send"}`))
			return
		}
		_, _ = w.Write([]byte(`{"MessageId":"ses-receipt"}`))
	}))
	defer server.Close()
	cfg := aws.Config{Region: "us-east-1", HTTPClient: server.Client(), Credentials: aws.CredentialsProviderFunc(func(context.Context) (aws.Credentials, error) {
		return aws.Credentials{AccessKeyID: "synthetic", SecretAccessKey: "synthetic"}, nil
	})}
	s := newSESSender(cfg, server.URL, "send@example.test", "send-events")
	if _, err := s.SendReceipt(t.Context(), message, Body{}); !errors.Is(err, ErrAmbiguousSend) || requestCount.Load() != 1 {
		t.Fatalf("SES unknown send: %v, count=%d", err, requestCount.Load())
	}
	if id, err := s.SendReceipt(t.Context(), message, Body{}); id != "ses-receipt" || err != nil {
		t.Fatalf("receipt = %q, %v", id, err)
	}
}
