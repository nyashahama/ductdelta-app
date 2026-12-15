package web

import (
	"encoding/json"
	"errors"
	"math"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/nyashahama/ductdelta-app/internal/domain"
)

type problemBody struct {
	Type             string              `json:"type"`
	Title            string              `json:"title"`
	Status           int                 `json:"status"`
	Code             string              `json:"code"`
	Detail           string              `json:"detail,omitempty"`
	Errors           []domain.FieldError `json:"errors,omitempty"`
	Current          any                 `json:"current,omitempty"`
	DegradedFeatures []string            `json:"degraded_features,omitempty"`
	RequestID        string              `json:"request_id,omitempty"`
}

var errorCodes = []struct {
	err    error
	status int
	code   string
}{
	{domain.ErrValidation, 422, "validation"},
	{domain.ErrBadRequest, 400, "bad_request"},
	{domain.ErrUnauthenticated, 401, "unauthenticated"},
	{domain.ErrInvalidCode, 401, "invalid_code"},
	{domain.ErrForbidden, 403, "forbidden"},
	{domain.ErrNotFound, 404, "not_found"},
	{domain.ErrConflict, 409, "conflict"},
	{domain.ErrInvalidTransition, 409, "invalid_transition"},
	{domain.ErrIdempotencyMismatch, 409, "idempotency_mismatch"},
	{domain.ErrVersionMismatch, 412, "version_mismatch"},
	{domain.ErrTooLarge, 413, "too_large"},
	{domain.ErrLibraryDocumentLimit, 413, "too_large"},
	{domain.ErrLibraryPageLimit, 413, "too_large"},
	{domain.ErrUpgradeRequired, 426, "upgrade_required"},
	{domain.ErrRateLimited, 429, "rate_limited"},
	{domain.ErrStoragePressure, 503, "storage_pressure"},
	{domain.ErrDegraded, 503, "degraded"},
}

func (p problemBody) write(w http.ResponseWriter, r *http.Request) {
	p.Type = "/errors/" + strings.ReplaceAll(p.Code, "_", "-")
	p.Title = http.StatusText(p.Status)
	p.RequestID = requestID(r.Context())
	w.Header().Set("Content-Type", "application/problem+json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(p.Status)
	_ = json.NewEncoder(w).Encode(p)
}

func problem(w http.ResponseWriter, r *http.Request, status int, code, detail string) {
	problemBody{Status: status, Code: code, Detail: detail}.write(w, r)
}

func WriteProblem(w http.ResponseWriter, r *http.Request, err error) {
	p := problemBody{Status: 500, Code: "internal"}
	for _, rule := range errorCodes {
		if errors.Is(err, rule.err) {
			p.Status, p.Code = rule.status, rule.code
			break
		}
	}
	if _, ok := errors.AsType[*http.MaxBytesError](err); ok {
		p.Status, p.Code = 413, "too_large"
	}
	// Only a refused sync item can safely replace its unclaimed file.
	// All missing, purged and unowned upload keys get the same reply.
	if errors.Is(err, domain.ErrUploadNotFound) && r.Context().Value(deferredSyncResponseKey{}) != nil {
		p.Code = "upload_not_found"
	}
	if v, ok := errors.AsType[*domain.ValidationError](err); ok {
		p.Errors = v.Fields
	}
	if v, ok := errors.AsType[*domain.VersionMismatchError](err); ok {
		p.Current = v.Current
	}
	if v, ok := errors.AsType[*domain.ConflictError](err); ok {
		p.Current = v.Current
	}
	if v, ok := errors.AsType[*domain.DegradedError](err); ok {
		p.DegradedFeatures = v.DegradedFeatures
	}
	if errors.Is(err, domain.ErrRateLimited) {
		after := time.Second
		if v, ok := errors.AsType[*domain.RateLimitError](err); ok {
			after = v.RetryAfter
		}
		w.Header().Set("Retry-After", strconv.Itoa(max(1, int(math.Ceil(after.Seconds())))))
	}
	if errors.Is(err, domain.ErrStoragePressure) {
		w.Header().Set("Retry-After", strconv.Itoa(int(domain.StoragePressureRetry.Seconds())))
		p.Detail = "Uploads and ingestion are temporarily paused because database storage is near capacity. Try again later."
	}
	switch {
	case errors.Is(err, domain.ErrLibraryDocumentLimit):
		p.Detail = domain.ErrLibraryDocumentLimit.Error()
	case errors.Is(err, domain.ErrLibraryPageLimit):
		p.Detail = domain.ErrLibraryPageLimit.Error()
	}
	if errors.Is(err, domain.ErrInvalidCode) {
		p.Detail = "That code didn't work. Send a new one."
	}
	p.write(w, r)
}
