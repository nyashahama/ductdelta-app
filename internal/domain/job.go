package domain

import (
	"fmt"
	"strings"
	"time"
	"unicode/utf8"
)

type JobStatus string

const (
	JobOpen       JobStatus = "open"
	JobInProgress JobStatus = "in_progress"
	JobClosed     JobStatus = "closed"
	JobCancelled  JobStatus = "cancelled"
)

// Job holds the fields used by its transition rules.
type Job struct {
	Status   JobStatus
	AssetID  *AssetID
	ClosedAt *time.Time
}

func (j Job) hasAsset() bool {
	return j.AssetID != nil && !j.AssetID.IsZero()
}

// StartSession records the start of a session. An empty current status means no session exists.
func (j Job) StartSession(current SessionStatus) (Job, error) {
	if (j.Status != JobOpen && j.Status != JobInProgress) || !j.hasAsset() || !current.permitsNewSession() {
		return j, fmt.Errorf("%w: cannot start a session on this job", ErrInvalidTransition)
	}
	j.Status = JobInProgress
	return j, nil
}

func (j Job) CloseWithoutSession(current SessionStatus, at time.Time) (Job, error) {
	if (j.Status != JobOpen && j.Status != JobInProgress) || !j.hasAsset() || !current.permitsNewSession() {
		return j, fmt.Errorf("%w: cannot close this job without a session", ErrInvalidTransition)
	}
	j.Status, j.ClosedAt = JobClosed, &at
	return j, nil
}

func (j Job) CloseWithSession(current SessionStatus, at time.Time) (Job, error) {
	if j.Status != JobInProgress || !current.isOpen() {
		return j, fmt.Errorf("%w: cannot close this job with the given session", ErrInvalidTransition)
	}
	j.Status, j.ClosedAt = JobClosed, &at
	return j, nil
}

func (j Job) Cancel(totalSessions int, at time.Time) (Job, error) {
	if j.Status != JobOpen || totalSessions != 0 {
		return j, fmt.Errorf("%w: only an open job with no sessions can be cancelled", ErrInvalidTransition)
	}
	j.Status, j.ClosedAt = JobCancelled, &at
	return j, nil
}

func (j Job) Reopen(reason string) (Job, error) {
	if j.Status != JobClosed || !nonBlankAtMost(reason, 1000) || utf8.RuneCountInString(strings.TrimSpace(reason)) < 3 {
		return j, fmt.Errorf("%w: reopening a closed job requires a reason of 3–1000 characters", ErrInvalidTransition)
	}
	j.Status, j.ClosedAt = JobInProgress, nil
	return j, nil
}
