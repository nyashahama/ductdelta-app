package email

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/nyashahama/ductdelta-app/internal/domain"
)

var (
	ErrAmbiguousSend = errors.New("email acceptance unknown")
	ErrRetryableSend = errors.New("email rejected before acceptance and may be retried")
	ErrRejectedSend  = errors.New("email rejected before acceptance")
)

type receiptSender interface {
	SendReceipt(context.Context, domain.EmailMessage, Body) (string, error)
}

// SendReceipt preserves the accepted-provider ID for senders that return one.
// The legacy transport is used by local logging and existing test mailboxes.
func SendReceipt(ctx context.Context, sender Sender, message domain.EmailMessage, body Body) (string, error) {
	if capable, ok := sender.(receiptSender); ok {
		return capable.SendReceipt(ctx, message, body)
	}
	return "", sender.Send(ctx, message, body)
}

// DeliveryReference identifies an outbox message in provider metadata without
// exposing its recipient, body or application record identifier.
func DeliveryReference(key string) string {
	sum := sha256.Sum256([]byte(key))
	return hex.EncodeToString(sum[:])
}

func sendHTTPClient() *http.Client {
	return &http.Client{Timeout: 12 * time.Second, CheckRedirect: func(_ *http.Request, _ []*http.Request) error {
		return http.ErrUseLastResponse
	}}
}

func providerHTTPFailure(status int) error {
	switch status {
	case http.StatusTooManyRequests:
		return fmt.Errorf("%w (HTTP %d)", ErrRetryableSend, status)
	case http.StatusBadRequest, http.StatusUnauthorized, http.StatusForbidden, http.StatusNotFound,
		http.StatusRequestEntityTooLarge, http.StatusUnsupportedMediaType, http.StatusUnprocessableEntity:
		return fmt.Errorf("%w (HTTP %d)", ErrRejectedSend, status)
	default:
		return fmt.Errorf("%w (HTTP %d)", ErrAmbiguousSend, status)
	}
}

func validateReceipt(id string) error {
	if id == "" || len(id) > 255 || strings.ContainsFunc(id, func(r rune) bool { return r < '!' || r > '~' }) {
		return fmt.Errorf("%w: provider did not return a usable acknowledgement", ErrAmbiguousSend)
	}
	return nil
}

func providerTransportFailure(err error) error {
	// Do not pass raw provider/transport messages to River. They can contain
	// addresses or fragments of transactional messages.
	if errors.Is(err, context.DeadlineExceeded) {
		return fmt.Errorf("%w: provider response timed out", ErrAmbiguousSend)
	}
	if errors.Is(err, io.EOF) {
		return fmt.Errorf("%w: provider closed the connection", ErrAmbiguousSend)
	}
	return fmt.Errorf("%w: provider request did not complete", ErrAmbiguousSend)
}
