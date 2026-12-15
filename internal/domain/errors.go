package domain

import (
	"errors"
	"fmt"
	"time"
)

const StoragePressureRetry = time.Minute

var (
	ErrValidation           = errors.New("validation")
	ErrBadRequest           = errors.New("bad request")
	ErrUnauthenticated      = errors.New("unauthenticated")
	ErrInvalidCode          = errors.New("invalid code")
	ErrForbidden            = errors.New("forbidden")
	ErrNotFound             = errors.New("not found")
	ErrUploadNotFound       = fmt.Errorf("upload: %w", ErrNotFound)
	ErrConflict             = errors.New("conflict")
	ErrInvalidTransition    = errors.New("invalid transition")
	ErrIdempotencyMismatch  = errors.New("idempotency mismatch")
	ErrVersionMismatch      = errors.New("version mismatch")
	ErrTooLarge             = errors.New("too large")
	ErrLibraryDocumentLimit = errors.New("The library has reached its 2,000-document limit. Delete a manual to free space or contact support.")
	ErrLibraryPageLimit     = errors.New("This manual exceeds the space available under the library’s 500,000-page limit. Delete manuals to free space or contact support.")
	ErrModelBudgetExhausted = errors.New("tenant language model budget exhausted")
	ErrUpgradeRequired      = errors.New("upgrade required")
	ErrRateLimited          = errors.New("rate limited")
	ErrStoragePressure      = errors.New("database storage is near capacity")
	ErrDegraded             = errors.New("degraded")
	ErrInvalidCard          = errors.New("invalid step card")
	ErrProhibitedBypass     = errors.New("prohibited safety-device bypass")
)

// FieldError locates a validation failure in the input.
type FieldError struct {
	Field   string `json:"field"`
	Message string `json:"message"`
}

// ValidationError describes one or more invalid fields.
type ValidationError struct {
	Fields []FieldError
}

func (e *ValidationError) Error() string {
	if len(e.Fields) == 0 {
		return ErrValidation.Error()
	}
	return fmt.Sprintf("%s: %s: %s", ErrValidation, e.Fields[0].Field, e.Fields[0].Message)
}

func (e *ValidationError) Unwrap() error { return ErrValidation }

func invalidField(field, message string) error {
	return &ValidationError{Fields: []FieldError{{Field: field, Message: message}}}
}

// ConflictError optionally carries the current resource.
type ConflictError struct{ Current any }

func (e *ConflictError) Error() string { return ErrConflict.Error() }
func (e *ConflictError) Unwrap() error { return ErrConflict }

// VersionMismatchError carries the current version of a stale resource.
type VersionMismatchError struct{ Current any }

func (e *VersionMismatchError) Error() string { return ErrVersionMismatch.Error() }
func (e *VersionMismatchError) Unwrap() error { return ErrVersionMismatch }

// RateLimitError indicates how long a caller should wait before retrying.
type RateLimitError struct{ RetryAfter time.Duration }

func (e *RateLimitError) Error() string { return ErrRateLimited.Error() }
func (e *RateLimitError) Unwrap() error { return ErrRateLimited }

// DegradedError identifies features that are currently unavailable.
type DegradedError struct{ DegradedFeatures []string }

func (e *DegradedError) Error() string { return ErrDegraded.Error() }
func (e *DegradedError) Unwrap() error { return ErrDegraded }
