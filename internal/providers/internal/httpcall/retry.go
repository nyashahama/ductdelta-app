// Package httpcall sends bounded requests to providers that permit replay.
package httpcall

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
)

// maxRetryDelay bounds a single wait even when the caller set no deadline;
// a provider asking for longer gets its response returned to the adapter.
const maxRetryDelay = 2 * time.Minute

// Do retries transient failures on a replayable request. The request context
// bounds all attempts, waiting, and reading the returned response.
func Do(client *http.Client, request *http.Request, retries int, backoff time.Duration) (*http.Response, error) {
	// Keep credentials and content at the original endpoint, even when a
	// caller supplies its own transport or HTTP client.
	redirectSafe := *client
	redirectSafe.CheckRedirect = func(*http.Request, []*http.Request) error {
		return http.ErrUseLastResponse
	}

	ctx := request.Context()
	req := request
	for attempt := 0; ; attempt++ {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		res, err := redirectSafe.Do(req)
		if err != nil && ctx.Err() != nil {
			return nil, ctx.Err()
		}
		if attempt == retries || request.GetBody == nil {
			return res, err
		}
		delay := backoff << attempt
		if err != nil {
			if !transientTransport(err) {
				return res, err
			}
		} else {
			if !transientStatus(res.StatusCode) {
				return res, nil
			}
			delay = max(delay, retryAfter(res.Header.Get("Retry-After")))
		}
		// If a retry cannot start within the budget, preserve the actual
		// response for the adapter instead of turning it into a timeout.
		if deadline, ok := ctx.Deadline(); ok && delay >= time.Until(deadline) || delay > maxRetryDelay {
			return res, err
		}
		if res != nil {
			_ = res.Body.Close()
		}
		if err := wait(ctx, delay); err != nil {
			return nil, err
		}
		req = request.Clone(ctx)
		req.Body, err = request.GetBody()
		if err != nil {
			return nil, err
		}
	}
}

func transientStatus(status int) bool {
	switch status {
	case http.StatusRequestTimeout, http.StatusTooManyRequests, http.StatusInternalServerError,
		http.StatusBadGateway, http.StatusServiceUnavailable, http.StatusGatewayTimeout:
		return true
	default:
		return false
	}
}

func transientTransport(err error) bool {
	var network net.Error
	return errors.As(err, &network) && network.Timeout() ||
		errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) ||
		errors.Is(err, syscall.ECONNRESET) || errors.Is(err, syscall.ECONNREFUSED) || errors.Is(err, syscall.EPIPE)
}

func retryAfter(value string) time.Duration {
	value = strings.TrimSpace(value)
	const maxDelay = time.Duration(1<<63 - 1)
	if seconds, err := strconv.ParseUint(value, 10, 64); err == nil || errors.Is(err, strconv.ErrRange) {
		if seconds > uint64(maxDelay/time.Second) {
			return maxDelay
		}
		return time.Duration(seconds) * time.Second
	}
	if date, err := http.ParseTime(value); err == nil {
		return time.Until(date)
	}
	return 0
}

func wait(ctx context.Context, delay time.Duration) error {
	timer := time.NewTimer(delay)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-timer.C:
		return ctx.Err()
	}
}
