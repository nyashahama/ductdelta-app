package app

import (
	"bytes"
	"context"
	"crypto/sha256"
	"errors"
	"io"
	"time"

	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/library/media"
	"github.com/nyashahama/ductdelta-app/internal/providers/blob"
	"github.com/nyashahama/ductdelta-app/internal/store"
)

// ReadPhoto verifies a tenant's uploaded object and returns an oriented image
// stripped of metadata. Consumers should use these bytes instead of a raw URL.
func (s *Library) ReadPhoto(ctx context.Context, who auth.Principal, key domain.UploadKey) ([]byte, string, error) {
	data, slot, err := s.readMedia(ctx, who, key, "photo", media.MaxPhotoBytes)
	if err != nil {
		return nil, "", err
	}
	image, contentType, err := media.PreparePhoto(slot.ContentType, data)
	if err != nil {
		return nil, "", mapMediaError(err)
	}
	if err := s.repo.MarkMediaVerified(ctx, who.TenantID, who.UserID, key, "photo"); err != nil {
		return nil, "", err
	}
	return image, contentType, nil
}

// ReadAudio verifies a tenant's uploaded object and the container duration
// before use by a transcription provider.
func (s *Library) ReadAudio(ctx context.Context, who auth.Principal, key domain.UploadKey) ([]byte, string, time.Duration, error) {
	data, slot, err := s.readMedia(ctx, who, key, "audio", media.MaxAudioBytes)
	if err != nil {
		return nil, "", 0, err
	}
	d, err := media.AudioDuration(slot.ContentType, data)
	if err != nil {
		return nil, "", 0, mapMediaError(err)
	}
	if err := s.repo.MarkMediaVerified(ctx, who.TenantID, who.UserID, key, "audio"); err != nil {
		return nil, "", 0, err
	}
	return data, slot.ContentType, d, nil
}

func (s *Library) readMedia(ctx context.Context, who auth.Principal, key domain.UploadKey, kind string, maxBytes int64) ([]byte, store.UploadSlot, error) {
	if err := auth.Require(who, auth.SearchLibrary, auth.Resource{TenantID: who.TenantID}); err != nil {
		return nil, store.UploadSlot{}, err
	}
	if err := s.libraryAvailable(true); err != nil {
		return nil, store.UploadSlot{}, err
	}
	slot, err := s.repo.Upload(ctx, who.TenantID.String(), string(key))
	if err != nil {
		return nil, slot, err
	}
	if slot.UploadedBy != who.UserID.String() {
		return nil, slot, domain.ErrNotFound
	}
	if slot.Kind != kind || slot.Bytes < 1 || slot.Bytes > maxBytes {
		return nil, slot, libraryField("key", "Upload a supported file within the size limit.")
	}
	info, err := s.objects.Head(ctx, slot.Key)
	if errors.Is(err, blob.ErrNotFound) {
		return nil, slot, libraryField("key", "Upload the media before using it.")
	}
	if err != nil {
		return nil, slot, libraryObjectUnavailable()
	}
	if info.Bytes != slot.Bytes || info.ContentType != slot.ContentType {
		return nil, slot, libraryField("key", "Uploaded content type or byte count differs from the slot.")
	}
	reader, err := s.objects.Get(ctx, slot.Key)
	if errors.Is(err, blob.ErrNotFound) {
		return nil, slot, libraryField("key", "Upload the media before using it.")
	}
	if err != nil {
		return nil, slot, libraryObjectUnavailable()
	}
	defer func() { _ = reader.Close() }()
	data, err := io.ReadAll(io.LimitReader(reader, slot.Bytes+1))
	if err != nil {
		return nil, slot, libraryObjectUnavailable()
	}
	if slot.Bytes != int64(len(data)) {
		return nil, slot, libraryField("key", "Uploaded byte count differs from the slot.")
	}
	if len(slot.SHA256) != 0 {
		digest := sha256.Sum256(data)
		if !bytes.Equal(slot.SHA256, digest[:]) {
			return nil, slot, libraryField("sha256", "The uploaded file differs from the declared digest.")
		}
	}
	return data, slot, nil
}

func mapMediaError(err error) error {
	switch {
	case errors.Is(err, media.ErrInvalidMedia):
		return libraryField("key", "The uploaded media does not match a supported format.")
	case errors.Is(err, media.ErrMediaTooLarge):
		return domain.ErrTooLarge
	default:
		return err
	}
}
