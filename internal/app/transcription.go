package app

import (
	"context"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/providers/voice"
	"github.com/nyashahama/ductdelta-app/internal/store"
	"time"
)

// UseTranscriber configures the service at startup.
func (d *Diagnosis) UseTranscriber(t voice.Transcriber) { d.speech = t }
func (d *Diagnosis) transcribe(ctx context.Context, p auth.Principal, id domain.SessionID, change store.SessionChange) (store.SessionChange, error) {
	audio := *change.Event
	attempt, complete, err := d.repo.ClaimTranscript(ctx, p, id, audio)
	if err != nil || complete {
		return change, err
	}
	unavailable := &domain.DegradedError{DegradedFeatures: []string{"typed_input"}}
	if attempt.IsZero() {
		return change, unavailable
	}
	// Ambiguous client or provider failures leave the audio event available for retry.
	defer func() {
		cleanup, cancel := context.WithTimeout(context.WithoutCancel(ctx), 3*time.Second)
		defer cancel()
		_ = d.repo.ReleaseTranscript(cleanup, p.TenantID, attempt)
	}()
	if d.speech == nil || d.media == nil {
		return change, unavailable
	}
	clip, err := eventPayload[domain.AudioPayload](audio.Payload)
	if err != nil {
		return change, err
	}
	bytes, media, _, err := d.media.ReadAudio(ctx, p, clip.Key)
	if err != nil {
		return change, err
	}
	providerCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	words, err := d.speech.Transcribe(providerCtx, media, bytes)
	if err != nil || !eventText(words.Text, 1, 4000) || !(words.Confidence >= 0 && words.Confidence <= 1) {
		return change, unavailable
	}
	next, err := d.repo.CompleteTranscript(ctx, p, id, audio, attempt, words.Text, words.Confidence)
	if err != nil {
		return change, err
	}
	next.Event = change.Event
	next.Created = change.Created
	return next, nil
}
