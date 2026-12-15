package app

import (
	"context"
	"sync"
	"time"

	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/providers/voice"
	"github.com/nyashahama/ductdelta-app/internal/store"
)

// UseTranscriber configures the service at startup.
func (d *Diagnosis) UseTranscriber(t voice.Transcriber) { d.speech = t }

type speechKey struct {
	tenant  domain.TenantID
	user    domain.UserID
	session domain.SessionID
	event   domain.EventID
}

type speechAttempt struct {
	done   chan struct{}
	change store.SessionChange
	err    error
}

type speechAttempts struct {
	mu       sync.Mutex
	active   map[speechKey]*speechAttempt
	previews map[previewKey]struct{}
}

// Each transcription may hold a 20 MiB clip. Call with mu held.
func (tasks *speechAttempts) full() bool {
	return len(tasks.active)+len(tasks.previews) >= 2
}

func validTranscript(words voice.Transcript) bool {
	return eventText(words.Text, 1, 4000) && words.Confidence >= 0 && words.Confidence <= 1
}

func voiceUnavailable() error {
	return &domain.DegradedError{DegradedFeatures: []string{"typed_input"}}
}

func (d *Diagnosis) appendAudio(ctx context.Context, p auth.Principal, id domain.SessionID, event domain.Event) (store.SessionChange, error) {
	var change store.SessionChange
	err := d.syncWithMedia(ctx, p, false, func(ctx context.Context) error {
		var err error
		change, err = d.recordEvent(ctx, p, id, event)
		return err
	})
	if err != nil {
		if ctx.Err() != nil {
			return change, voiceUnavailable()
		}
		return change, err
	}
	// A retry can arrive after the original audio has been purged or after
	// the session was closed. Its recorded transcript still completes the event.
	for _, e := range change.Events {
		if e.Kind == domain.EventTranscript && e.Seq > change.Event.Seq {
			transcript, err := eventPayload[domain.TranscriptPayload](e.Payload)
			if err != nil {
				return change, err
			}
			if transcript.AudioSeq == change.Event.Seq {
				return change, nil
			}
		}
	}
	if change.Status != domain.SessionActive {
		return change, domain.ErrInvalidTransition
	}
	if d.speech == nil || d.media == nil {
		return change, voiceUnavailable()
	}
	job := d.startSpeech(p, id, change)
	if job == nil {
		return change, voiceUnavailable()
	}
	select {
	case <-ctx.Done():
		return change, voiceUnavailable()
	case <-job.done:
		if job.err != nil {
			return change, job.err
		}
		// Each waiter retains its own event ID and creation status.
		change.StoredSession = job.change.StoredSession
		change.Lease = job.change.Lease
		return change, nil
	}
}

// Each process shares in-flight work for the same authorized recording. The
// PostgreSQL claim fences provider calls across processes.
func (d *Diagnosis) startSpeech(p auth.Principal, id domain.SessionID, change store.SessionChange) *speechAttempt {
	key := speechKey{p.TenantID, p.UserID, id, change.Event.ID}
	tasks := &d.transcripts
	tasks.mu.Lock()
	defer tasks.mu.Unlock()
	if job := tasks.active[key]; job != nil {
		return job
	}
	if tasks.full() || d.root.Err() != nil {
		return nil
	}
	if tasks.active == nil {
		tasks.active = make(map[speechKey]*speechAttempt)
	}
	job := &speechAttempt{done: make(chan struct{})}
	tasks.active[key] = job
	d.workers.Go(func() {
		job.change, job.err = d.transcribeRecording(p, id, change)
		if job.err == nil {
			d.launch(p.TenantID, id, job.change.Lease)
		}
		tasks.mu.Lock()
		delete(tasks.active, key)
		close(job.done)
		tasks.mu.Unlock()
	})
	return job
}

func (d *Diagnosis) transcribeRecording(p auth.Principal, id domain.SessionID, change store.SessionChange) (store.SessionChange, error) {
	audio := *change.Event
	clip, err := eventPayload[domain.AudioPayload](audio.Payload)
	if err != nil {
		return change, err
	}
	readCtx, stopRead := context.WithTimeout(d.root, syncMediaTimeout)
	data, mime, _, err := d.media.ReadAudio(readCtx, p, clip.Key)
	stopRead()
	if err != nil {
		return change, err
	}

	// Claim only after the bytes arrive. Both the provider call and its commit
	// fit inside the 60-second claim, even after a slow object read.
	ctx, cancel := context.WithTimeout(d.root, 45*time.Second)
	defer cancel()
	attempt, complete, err := d.repo.ClaimTranscript(ctx, p, id, audio)
	if err != nil {
		return change, err
	}
	if complete {
		change.StoredSession, err = d.repo.Get(ctx, p, id)
		return change, err
	}
	if attempt.IsZero() {
		return change, voiceUnavailable()
	}
	defer func() {
		cleanup, cancel := context.WithTimeout(context.WithoutCancel(ctx), 3*time.Second)
		defer cancel()
		_ = d.repo.ReleaseTranscript(cleanup, p.TenantID, attempt)
	}()
	providerCtx, stopProvider := context.WithTimeout(ctx, 30*time.Second)
	words, err := d.speech.Transcribe(providerCtx, mime, data)
	stopProvider()
	if err != nil || !validTranscript(words) {
		return change, voiceUnavailable()
	}
	return d.repo.CompleteTranscript(ctx, p, id, audio, attempt, words.Text, words.Confidence)
}
