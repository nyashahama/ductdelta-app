package llm

import (
	"context"
	"errors"
	"io"
	"net"
	"net/http"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/anthropics/anthropic-sdk-go"
)

type stepTransportError struct {
	cause error
	after time.Duration
}

func (e *stepTransportError) Error() string { return e.cause.Error() }
func (e *stepTransportError) Unwrap() error { return e.cause }

// StepRetryDelay returns the provider's minimum wait for a transient failure.
func StepRetryDelay(err error) (time.Duration, bool) {
	var transient *stepTransportError
	if errors.As(err, &transient) {
		return transient.after, true
	}
	return 0, false
}

func classifyStepTransport(err error) error {
	if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
		return err
	}
	var api *anthropic.Error
	if errors.As(err, &api) {
		var header http.Header
		if api.Response != nil {
			header = api.Response.Header
		}
		return classifyStepStatus(err, api.StatusCode, string(api.Type()), header)
	}
	switch {
	case errors.Is(err, errStepStreamIdle), errors.Is(err, io.EOF), errors.Is(err, io.ErrUnexpectedEOF),
		errors.Is(err, syscall.ECONNRESET), errors.Is(err, syscall.ECONNREFUSED), errors.Is(err, syscall.EPIPE):
		return &stepTransportError{cause: err}
	}
	var network net.Error
	var dns *net.DNSError
	if (errors.As(err, &network) && network.Timeout()) || (errors.As(err, &dns) && dns.IsTemporary) {
		return &stepTransportError{cause: err}
	}
	return err
}

func classifyStepStatus(err error, status int, streamedType string, header http.Header) error {
	if header.Get("x-should-retry") == "false" {
		return err
	}
	switch status {
	case 408, 429, 500, 502, 503, 504, 529:
		return &stepTransportError{cause: err, after: stepRetryAfter(header.Get("Retry-After"))}
	case http.StatusOK: // The SDK retains the HTTP status for a streamed error event.
		switch streamedType {
		case "api_error", "overloaded_error", "rate_limit_error":
			return &stepTransportError{cause: err, after: stepRetryAfter(header.Get("Retry-After"))}
		}
	}
	return err
}

func stepRetryAfter(value string) time.Duration {
	const maximum = 2 * time.Minute
	value = strings.TrimSpace(value)
	seconds, err := strconv.ParseInt(value, 10, 64)
	if err == nil {
		return time.Duration(min(max(seconds, 0), int64(maximum/time.Second))) * time.Second
	}
	if errors.Is(err, strconv.ErrRange) && seconds > 0 {
		return maximum
	}
	if deadline, err := http.ParseTime(value); err == nil {
		return min(max(time.Until(deadline), 0), maximum)
	}
	return 0
}
