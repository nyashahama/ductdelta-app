package app

import (
	"context"
	"time"

	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
)

// UploadMediaVerifier validates and prepares data before the upload is referenced.
type UploadMediaVerifier interface {
	ReadPhoto(context.Context, auth.Principal, domain.UploadKey) ([]byte, string, error)
	ReadAudio(context.Context, auth.Principal, domain.UploadKey) ([]byte, string, time.Duration, error)
}

func firstMediaVerifier(verifiers []UploadMediaVerifier) UploadMediaVerifier {
	if len(verifiers) == 0 {
		return nil
	}
	return verifiers[0]
}

func verifyUploadMedia(ctx context.Context, verifier UploadMediaVerifier, p auth.Principal, photoKeys []domain.UploadKey, audioKey domain.UploadKey) error {
	if verifier == nil {
		return &domain.DegradedError{DegradedFeatures: []string{"media_verification"}}
	}
	for _, key := range photoKeys {
		if _, _, err := verifier.ReadPhoto(ctx, p, key); err != nil {
			return err
		}
	}
	if audioKey != "" {
		if _, _, _, err := verifier.ReadAudio(ctx, p, audioKey); err != nil {
			return err
		}
	}
	return nil
}

func (d *Diagnosis) verifyEventMedia(ctx context.Context, p auth.Principal, event domain.Event) error {
	switch event.Kind {
	case domain.EventPhoto:
		picture, err := eventPayload[domain.PhotoPayload](event.Payload)
		if err != nil {
			return err
		}
		return verifyUploadMedia(ctx, d.media, p, []domain.UploadKey{picture.Key}, "")
	case domain.EventAudio:
		sound, err := eventPayload[domain.AudioPayload](event.Payload)
		if err != nil {
			return err
		}
		return verifyUploadMedia(ctx, d.media, p, nil, sound.Key)
	default:
		return domain.ErrInvalidTransition
	}
}
