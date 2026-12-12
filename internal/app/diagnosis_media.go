package app

import (
	"context"
	"errors"
	"time"

	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/store"
)

// UploadMediaVerifier verifies owned uploads. Only the diagnosis service can
// resolve another technician's photo after checking access to the visit.
type UploadMediaVerifier interface {
	readVisitPhoto(context.Context, auth.Principal, domain.UserID, domain.UploadKey) ([]byte, string, error)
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

// VisitPhoto reads a numbered image from an event on an authorized session.
// Neither the storage key nor the uploader is supplied by the caller.
func (d *Diagnosis) VisitPhoto(ctx context.Context, viewer auth.Principal, session domain.SessionID, event domain.EventID, number int) ([]byte, string, error) {
	if number < 1 {
		return nil, "", domain.ErrBadRequest
	}
	visit, err := d.Get(ctx, viewer, session)
	if err != nil {
		return nil, "", err
	}
	for _, entry := range visit.Events {
		if entry.ID != event || entry.Actor != domain.ActorTech || entry.ActorUserID == nil {
			continue
		}
		key := eventPhoto(entry, number)
		if !validFieldPhoto(viewer.TenantID, key) {
			return nil, "", domain.ErrNotFound
		}
		if d.media == nil {
			return nil, "", mediaUnavailable()
		}
		// A single image can decode to 32 megapixels. Bound simultaneous
		// previews separately from the steps technicians are waiting on.
		select {
		case d.photoReads <- struct{}{}:
			defer func() { <-d.photoReads }()
		default:
			return nil, "", &domain.RateLimitError{RetryAfter: time.Second}
		}
		return d.media.readVisitPhoto(ctx, viewer, *entry.ActorUserID, key)
	}
	return nil, "", domain.ErrNotFound
}

func eventPhoto(entry domain.Event, number int) domain.UploadKey {
	switch entry.Kind {
	case domain.EventSymptom:
		issue, err := eventPayload[domain.SymptomPayload](entry.Payload)
		if err == nil && number > 0 && number <= len(issue.PhotoKeys) {
			return issue.PhotoKeys[number-1]
		}
	case domain.EventPhoto:
		photo, err := eventPayload[domain.PhotoPayload](entry.Payload)
		if err == nil && number == 1 {
			return photo.Key
		}
	}
	return ""
}
