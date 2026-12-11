package domain

import (
	"fmt"
	"strings"
)

type DocumentStatus string

const (
	DocumentUploaded      DocumentStatus = "uploaded"
	DocumentProcessing    DocumentStatus = "processing"
	DocumentReady         DocumentStatus = "ready"
	DocumentReadyWithGaps DocumentStatus = "ready_with_gaps"
	DocumentFailed        DocumentStatus = "failed"
)

type Document struct {
	Status        DocumentStatus
	FailureReason string
}

// StartProcessing requires the ingestion job to have verified an unencrypted PDF.
func (d Document) StartProcessing(validUnencryptedPDF bool) (Document, error) {
	if d.Status != DocumentUploaded || !validUnencryptedPDF {
		return d, fmt.Errorf("%w: processing requires a valid unencrypted PDF", ErrInvalidTransition)
	}
	d.Status = DocumentProcessing
	return d, nil
}

func (d Document) Fail(reason string) (Document, error) {
	if (d.Status != DocumentUploaded && d.Status != DocumentProcessing) || strings.TrimSpace(reason) == "" {
		return d, fmt.Errorf("%w: whole-file failure requires a reason", ErrInvalidTransition)
	}
	d.Status, d.FailureReason = DocumentFailed, reason
	return d, nil
}

func (d Document) Finish(pagesPending, pagesFailed int) (Document, error) {
	if d.Status != DocumentProcessing || pagesPending != 0 || pagesFailed < 0 {
		return d, fmt.Errorf("%w: processing has not finished", ErrInvalidTransition)
	}
	d.Status = DocumentReady
	if pagesFailed > 0 {
		d.Status = DocumentReadyWithGaps
	}
	return d, nil
}

func (d Document) Retry(pagesFailed int) (Document, error) {
	if pagesFailed < 0 || (d.Status != DocumentFailed && (d.Status != DocumentReadyWithGaps || pagesFailed == 0)) {
		return d, fmt.Errorf("%w: only failed pages or whole-file failures can be retried", ErrInvalidTransition)
	}
	d.Status, d.FailureReason = DocumentProcessing, ""
	return d, nil
}
