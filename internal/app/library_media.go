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
	data, slot, digest, err := s.readMedia(ctx, who, who.UserID, key, "photo", media.MaxPhotoBytes)
	if err != nil {
		return nil, "", err
	}
	image, contentType, err := media.PreparePhoto(slot.ContentType, data)
	if err != nil {
		return nil, "", mediaContentProblem(err)
	}
	if err := s.repo.MarkMediaVerified(ctx, who.TenantID, who.UserID, key, "photo", digest); err != nil {
		return nil, "", mediaContentProblem(err)
	}
	return image, contentType, nil
}

// Unit and visit evidence can be read by an authorized colleague. Keep
// the viewer's permissions separate from the recorded uploader, and never
// create a new reference or pin a new digest while viewing evidence.
func (s *Library) readReferencedPhoto(ctx context.Context, viewer auth.Principal, uploader domain.UserID, key domain.UploadKey) ([]byte, string, error) {
	// Each image can decode to 32 megapixels. Bound all previews together,
	// separately from the diagnostic steps technicians are waiting on.
	select {
	case s.photoReads <- struct{}{}:
		defer func() { <-s.photoReads }()
	default:
		return nil, "", &domain.RateLimitError{RetryAfter: time.Second}
	}
	data, slot, _, err := s.readMedia(ctx, viewer, uploader, key, "photo", media.MaxPhotoBytes)
	if err != nil {
		return nil, "", err
	}
	if slot.ReferencedAt == nil || len(slot.SHA256) != sha256.Size {
		return nil, "", domain.ErrNotFound
	}
	image, contentType, err := media.PreparePhoto(slot.ContentType, data)
	if err != nil {
		return nil, "", mediaContentProblem(err)
	}
	return image, contentType, nil
}

// ReadAudio verifies a tenant's uploaded object and the container duration
// before use by a transcription provider.
func (s *Library) ReadAudio(ctx context.Context, who auth.Principal, key domain.UploadKey) ([]byte, string, time.Duration, error) {
	data, slot, digest, err := s.readMedia(ctx, who, who.UserID, key, "audio", media.MaxAudioBytes)
	if err != nil {
		return nil, "", 0, err
	}
	d, err := media.AudioDuration(slot.ContentType, data)
	if err != nil {
		return nil, "", 0, mediaContentProblem(err)
	}
	if err := s.repo.MarkMediaVerified(ctx, who.TenantID, who.UserID, key, "audio", digest); err != nil {
		return nil, "", 0, mediaContentProblem(err)
	}
	return data, slot.ContentType, d, nil
}

func (s *Library) readMedia(ctx context.Context, who auth.Principal, uploader domain.UserID, key domain.UploadKey, kind string, maxBytes int64) ([]byte, store.UploadSlot, [sha256.Size]byte, error) {
	var digest [sha256.Size]byte
	if err := auth.Require(who, auth.SearchLibrary, auth.Resource{TenantID: who.TenantID}); err != nil {
		return nil, store.UploadSlot{}, digest, err
	}
	if err := s.libraryAvailable(true); err != nil {
		return nil, store.UploadSlot{}, digest, err
	}
	slot, err := s.repo.Upload(ctx, who.TenantID.String(), string(key))
	if err != nil {
		return nil, slot, digest, err
	}
	if slot.UploadedBy != uploader.String() {
		return nil, slot, digest, domain.ErrNotFound
	}
	if slot.Kind != kind || slot.Bytes < 1 || slot.Bytes > maxBytes {
		return nil, slot, digest, libraryField("key", "Upload a supported file within the size limit.")
	}
	info, err := s.objects.Head(ctx, slot.Key)
	if errors.Is(err, blob.ErrNotFound) {
		return nil, slot, digest, libraryField("key", "Upload the media before using it.")
	}
	if err != nil {
		return nil, slot, digest, libraryObjectUnavailable()
	}
	if info.Bytes != slot.Bytes || info.ContentType != slot.ContentType {
		return nil, slot, digest, libraryField("key", "Uploaded content type or byte count differs from the slot.")
	}
	reader, err := s.objects.Get(ctx, slot.Key)
	if errors.Is(err, blob.ErrNotFound) {
		return nil, slot, digest, libraryField("key", "Upload the media before using it.")
	}
	if err != nil {
		return nil, slot, digest, libraryObjectUnavailable()
	}
	defer func() { _ = reader.Close() }()
	data, err := io.ReadAll(io.LimitReader(reader, slot.Bytes+1))
	if err != nil {
		return nil, slot, digest, libraryObjectUnavailable()
	}
	if slot.Bytes != int64(len(data)) {
		return nil, slot, digest, libraryField("key", "Uploaded byte count differs from the slot.")
	}
	digest = sha256.Sum256(data)
	if len(slot.SHA256) != 0 && !bytes.Equal(slot.SHA256, digest[:]) {
		return nil, slot, digest, mediaContentProblem(store.ErrUploadDigestMismatch)
	}
	return data, slot, digest, nil
}

// mediaContentRejection records a verdict on bytes from the immutable upload.
type mediaContentRejection struct{ err error }

func (r *mediaContentRejection) Error() string { return r.err.Error() }
func (r *mediaContentRejection) Unwrap() error { return r.err }

func mediaContentProblem(err error) error {
	var problem error
	switch {
	case errors.Is(err, store.ErrUploadDigestMismatch):
		problem = libraryField("sha256", "The uploaded file differs from the recorded digest.")
	case errors.Is(err, media.ErrInvalidMedia):
		problem = libraryField("key", "The uploaded media does not match a supported format.")
	case errors.Is(err, media.ErrMediaTooLarge):
		problem = domain.ErrTooLarge
	default:
		return err
	}
	return &mediaContentRejection{err: problem}
}

// VerifyLegacyArchivePhoto validates a historical photo before the backup
// operator records the first observed digest of its original bytes.
func VerifyLegacyArchivePhoto(contentType string, original io.Reader) error {
	raw, err := io.ReadAll(io.LimitReader(original, media.MaxPhotoBytes+1))
	if err != nil {
		return err
	}
	_, _, err = media.PreparePhoto(contentType, raw)
	return err
}
