package domain

import (
	"errors"
	"testing"
	"time"
)

func TestJobTransitions(t *testing.T) {
	now := time.Date(2026, 1, 2, 0, 0, 0, 0, time.UTC)
	asset := AssetID{1}
	job := Job{Status: JobOpen, AssetID: &asset}
	unidentified := Job{Status: JobOpen}
	inProgress := Job{Status: JobInProgress, AssetID: &asset}
	closed := Job{Status: JobClosed, AssetID: &asset, ClosedAt: &now}
	for _, tc := range []struct {
		name   string
		change func() (Job, error)
		want   JobStatus
	}{
		{"start", func() (Job, error) { return job.StartSession("") }, JobInProgress},
		{"start without identification", func() (Job, error) { return unidentified.StartSession("") }, ""},
		{"start after abandoned", func() (Job, error) { return inProgress.StartSession(SessionAbandoned) }, JobInProgress},
		{"start after reopen", func() (Job, error) { return inProgress.StartSession(SessionClosed) }, JobInProgress},
		{"start with active session", func() (Job, error) { return inProgress.StartSession(SessionActive) }, ""},
		{"cancel", func() (Job, error) { return job.Cancel(0, now) }, JobCancelled},
		{"cancel after past session", func() (Job, error) { return job.Cancel(1, now) }, ""},
		{"close open", func() (Job, error) { return job.CloseWithoutSession("", now) }, JobClosed},
		{"close without session after abandoned", func() (Job, error) { return inProgress.CloseWithoutSession(SessionAbandoned, now) }, JobClosed},
		{"cannot bypass active session", func() (Job, error) { return inProgress.CloseWithoutSession(SessionActive, now) }, ""},
		{"cannot bypass concluded session", func() (Job, error) { return inProgress.CloseWithoutSession(SessionConcluded, now) }, ""},
		{"close with active session", func() (Job, error) { return inProgress.CloseWithSession(SessionActive, now) }, JobClosed},
		{"close with concluded session", func() (Job, error) { return inProgress.CloseWithSession(SessionConcluded, now) }, JobClosed},
		{"close with abandoned session", func() (Job, error) { return inProgress.CloseWithSession(SessionAbandoned, now) }, ""},
		{"close without asset", func() (Job, error) { return unidentified.CloseWithoutSession("", now) }, ""},
		{"reopen", func() (Job, error) { return closed.Reopen("Follow-up visit") }, JobInProgress},
		{"reopen without reason", func() (Job, error) { return closed.Reopen("  ") }, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, err := tc.change()
			if tc.want == "" {
				if !errors.Is(err, ErrInvalidTransition) {
					t.Errorf("got %v, want ErrInvalidTransition", err)
				}
				return
			}
			if err != nil || got.Status != tc.want {
				t.Fatalf("change = %+v, %v, want status %s", got, err, tc.want)
			}
			if tc.want == JobClosed || tc.want == JobCancelled {
				if got.ClosedAt == nil || !got.ClosedAt.Equal(now) {
					t.Errorf("ClosedAt = %v, want %v", got.ClosedAt, now)
				}
			} else if got.ClosedAt != nil {
				t.Errorf("ClosedAt = %v, want nil", got.ClosedAt)
			}
		})
	}
}

func TestDocumentTransitions(t *testing.T) {
	uploaded := Document{Status: DocumentUploaded}
	processing := Document{Status: DocumentProcessing}
	for _, tc := range []struct {
		action func() (Document, error)
		want   DocumentStatus
		reason string
	}{
		{func() (Document, error) { return uploaded.StartProcessing(true) }, DocumentProcessing, ""},
		{func() (Document, error) { return uploaded.StartProcessing(false) }, "", ""},
		{func() (Document, error) { return uploaded.Fail("invalid PDF") }, DocumentFailed, "invalid PDF"},
		{func() (Document, error) { return processing.Fail("parse failed") }, DocumentFailed, "parse failed"},
		{func() (Document, error) { return uploaded.Fail("") }, "", ""},
		{func() (Document, error) { return processing.Finish(1, 0) }, "", ""},
		{func() (Document, error) { return processing.Finish(0, 0) }, DocumentReady, ""},
		{func() (Document, error) { return processing.Finish(0, 1) }, DocumentReadyWithGaps, ""},
		{func() (Document, error) { return (Document{Status: DocumentReadyWithGaps}).Retry(1) }, DocumentProcessing, ""},
		{func() (Document, error) { return (Document{Status: DocumentReadyWithGaps}).Retry(0) }, "", ""},
		{func() (Document, error) {
			return (Document{Status: DocumentFailed, FailureReason: "invalid PDF"}).Retry(0)
		}, DocumentProcessing, ""},
		{func() (Document, error) { return (Document{Status: DocumentReady}).Retry(1) }, "", ""},
	} {
		got, err := tc.action()
		if tc.want == "" {
			if !errors.Is(err, ErrInvalidTransition) {
				t.Errorf("got %v, want ErrInvalidTransition", err)
			}
		} else if err != nil || got.Status != tc.want || got.FailureReason != tc.reason {
			t.Errorf("change = %+v, %v, want status %s with reason %q", got, err, tc.want, tc.reason)
		}
	}
}

func TestSessionCloseAndAbandon(t *testing.T) {
	for _, status := range []SessionStatus{SessionActive, SessionConcluded, SessionClosed, SessionAbandoned} {
		session := Session{State: State{Status: status}, Lease: &StepLease{ForSeq: 1}}
		for _, tc := range []struct {
			change func() (Session, error)
			want   SessionStatus
		}{{session.Close, SessionClosed}, {session.Abandon, SessionAbandoned}} {
			got, err := tc.change()
			if status == SessionActive || status == SessionConcluded {
				if err != nil || got.State.Status != tc.want || got.Lease != nil {
					t.Errorf("finish %s = %+v, %v", status, got, err)
				}
			} else if !errors.Is(err, ErrInvalidTransition) {
				t.Errorf("finish terminal %s = %v", status, err)
			}
		}
	}
}
