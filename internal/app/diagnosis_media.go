package app

import (
	"context"
	"errors"
	"time"

	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/store"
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

func applyWithVerifiedMedia[T any](ctx context.Context, verifier UploadMediaVerifier, p auth.Principal, apply func() (T, error)) (T, error) {
	var verified map[store.UnverifiedUpload]bool
	for {
		result, err := apply()
		slot, needed := errors.AsType[*store.UnverifiedUpload](err)
		if !needed {
			return result, err
		}
		if scope, grouped := ctx.Value(syncMediaKey{}).(*syncMediaAttempt); grouped {
			return result, scope.require(p, verifier, *slot)
		}
		if verified[*slot] {
			return result, mediaUnavailable()
		}
		if err := verifyMedia(ctx, verifier, p, *slot); err != nil {
			return result, err
		}
		if verified == nil {
			verified = make(map[store.UnverifiedUpload]bool)
		}
		verified[*slot] = true
	}
}

func verifyMedia(ctx context.Context, verifier UploadMediaVerifier, p auth.Principal, slot store.UnverifiedUpload) error {
	if verifier == nil {
		return mediaUnavailable()
	}
	switch slot.Kind {
	case "photo":
		_, _, err := verifier.ReadPhoto(ctx, p, slot.Key)
		return err
	case "audio":
		_, _, _, err := verifier.ReadAudio(ctx, p, slot.Key)
		return err
	default:
		return domain.ErrInvalidTransition
	}
}

func mediaUnavailable() error {
	return &domain.DegradedError{DegradedFeatures: []string{"media_verification"}}
}
