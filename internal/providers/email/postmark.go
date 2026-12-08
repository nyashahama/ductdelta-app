package email

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"

	"github.com/nyashahama/ductdelta-app/internal/domain"
)

type postmarkSender struct {
	client              *http.Client
	endpoint, key, from string
}

func (s *postmarkSender) Send(ctx context.Context, message domain.EmailMessage, body Body) error {
	_, err := s.SendReceipt(ctx, message, body)
	return err
}

func (s *postmarkSender) SendReceipt(ctx context.Context, message domain.EmailMessage, body Body) (string, error) {
	payload, err := json.Marshal(struct {
		From, To, Subject, TextBody, HtmlBody string
		Metadata                              map[string]string
		TrackOpens                            bool
		TrackLinks                            string
	}{
		From: s.from, To: message.To, Subject: body.Subject, TextBody: body.Text, HtmlBody: body.HTML,
		Metadata: map[string]string{"ductdelta_ref": DeliveryReference(message.IdempotencyKey)}, TrackLinks: "None",
	})
	if err != nil {
		return "", err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, s.endpoint, bytes.NewReader(payload))
	if err != nil {
		return "", err
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Postmark-Server-Token", s.key)
	resp, err := s.client.Do(req)
	if err != nil {
		return "", providerTransportFailure(err)
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		return "", providerHTTPFailure(resp.StatusCode)
	}
	var ack struct {
		ErrorCode *int
		MessageID string
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 8192)).Decode(&ack); err != nil || ack.ErrorCode == nil {
		return "", fmt.Errorf("%w: Postmark acknowledgement is incomplete", ErrAmbiguousSend)
	}
	if *ack.ErrorCode != 0 {
		return "", fmt.Errorf("%w (Postmark error %d)", ErrRejectedSend, *ack.ErrorCode)
	}
	if err := validateReceipt(ack.MessageID); err != nil {
		return "", err
	}
	return ack.MessageID, nil
}
