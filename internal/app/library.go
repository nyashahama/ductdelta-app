package app

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/providers/blob"
	"github.com/nyashahama/ductdelta-app/internal/store"
)

const uploadExpiry = 10 * time.Minute

type Library struct {
	repo       *store.LibraryStore
	objects    blob.Store
	photoReads chan struct{}
}

func NewLibrary(repo *store.LibraryStore, objects blob.Store) *Library {
	return &Library{repo: repo, objects: objects, photoReads: make(chan struct{}, 2)}
}

type UploadRequest struct {
	Kind        string `json:"kind"`
	ContentType string `json:"content_type"`
	Bytes       int64  `json:"bytes"`
	SHA256      string `json:"sha256"`
}

type SignedUpload struct {
	Key       string            `json:"key"`
	URL       string            `json:"put_url"`
	Headers   map[string]string `json:"required_headers"`
	ExpiresAt time.Time         `json:"expires_at"`
}

func (s *Library) Upload(ctx context.Context, who auth.Principal, request UploadRequest) (SignedUpload, error) {
	action := auth.SearchLibrary
	switch request.Kind {
	case "manual":
		action = auth.ManageDocuments
	case "import":
		action = auth.ManageTenantData
	}
	if err := auth.Require(who, action, auth.Resource{TenantID: who.TenantID}); err != nil {
		return SignedUpload{}, err
	}
	if err := s.libraryAvailable(true); err != nil {
		return SignedUpload{}, err
	}
	if err := validateUpload(request); err != nil {
		return SignedUpload{}, err
	}
	digest, err := hex.DecodeString(request.SHA256)
	if err != nil || (request.SHA256 != "" && (len(digest) != sha256.Size || request.SHA256 != strings.ToLower(request.SHA256))) ||
		(request.Kind == "manual" && len(digest) == 0) {
		return SignedUpload{}, libraryField("sha256", "Provide a lowercase SHA-256 digest.")
	}
	if len(digest) == 0 {
		digest = nil
	}
	if err := s.repo.CheckIngestAdmission(ctx); err != nil {
		return SignedUpload{}, err
	}
	id, err := uuid.NewV7()
	if err != nil {
		return SignedUpload{}, err
	}
	key := "t/" + who.TenantID.String() + "/uploads/" + id.String()
	signed, err := s.objects.PresignPut(ctx, key, blob.PutSpec{ContentType: request.ContentType, Bytes: request.Bytes, SHA256: digest}, uploadExpiry)
	if err != nil {
		return SignedUpload{}, libraryObjectUnavailable()
	}
	slot := store.UploadSlot{Key: key, Kind: request.Kind, ContentType: request.ContentType, Bytes: request.Bytes, SHA256: digest}
	if err := s.repo.CreateUpload(ctx, who.TenantID.String(), who.UserID.String(), slot); err != nil {
		return SignedUpload{}, err
	}
	return SignedUpload{Key: key, URL: signed.URL, Headers: signed.Headers, ExpiresAt: time.Now().Add(uploadExpiry)}, nil
}

func validateUpload(r UploadRequest) error {
	var limit int64
	var validType bool
	switch r.Kind {
	case "photo":
		limit, validType = 15<<20, r.ContentType == "image/jpeg" || r.ContentType == "image/png" || r.ContentType == "image/heic"
	case "audio":
		limit, validType = 20<<20, r.ContentType == "audio/aac" || r.ContentType == "audio/mp4" || r.ContentType == "audio/wav"
	case "manual":
		limit, validType = 200<<20, r.ContentType == "application/pdf"
	case "import":
		limit, validType = 50<<20, r.ContentType == "text/csv"
	default:
		return libraryField("kind", "Choose a supported upload kind.")
	}
	if !validType || r.Bytes < 1 {
		return libraryField("content_type", "Provide a supported file type and positive byte count.")
	}
	if r.Bytes > limit {
		return domain.ErrTooLarge
	}
	return nil
}

func (s *Library) Register(ctx context.Context, who auth.Principal, input domain.ManualInput, requestID string) (domain.Manual, bool, error) {
	if err := auth.Require(who, auth.ManageDocuments, auth.Resource{TenantID: who.TenantID}); err != nil {
		return domain.Manual{}, false, err
	}
	if err := s.libraryAvailable(true); err != nil {
		return domain.Manual{}, false, err
	}
	id, err := domain.ParseDocumentID(input.ID)
	if err != nil || !strings.HasPrefix(input.Key, "t/"+who.TenantID.String()+"/uploads/") {
		return domain.Manual{}, false, libraryField("key", "Provide an upload key in this tenant and a document ID.")
	}
	input.ID = id.String()
	if err := validateManual(input.Title, input.Kind, input.ModelIDs); err != nil {
		return domain.Manual{}, false, err
	}
	if err := s.repo.CheckIngestAdmission(ctx); err != nil {
		if errors.Is(err, domain.ErrStoragePressure) {
			doc, err := s.repo.ReplayManualRegistration(ctx, who.TenantID.String(), input)
			return doc, false, err
		}
		return domain.Manual{}, false, err
	}
	slot, err := s.repo.Upload(ctx, who.TenantID.String(), input.Key)
	if err != nil {
		return domain.Manual{}, false, err
	}
	if slot.Kind != "manual" || (slot.ReferencedAt == nil && time.Since(slot.CreatedAt) > 24*time.Hour) {
		return domain.Manual{}, false, libraryField("key", "Create a new manual upload slot.")
	}
	if err := s.verifyManualObject(ctx, slot); err != nil {
		return domain.Manual{}, false, err
	}
	doc, created, err := s.repo.RegisterManual(ctx, who, input, requestID)
	if errors.Is(err, domain.ErrStoragePressure) {
		doc, err = s.repo.ReplayManualRegistration(ctx, who.TenantID.String(), input)
	}
	return doc, created, err
}

// verifyManualObject checks the uploaded bytes for both native S3 checksums and
// R2's signed metadata path. A successfully uploaded slot can be registered again
// after a lost response without overwriting the original object.
func (s *Library) verifyManualObject(ctx context.Context, slot store.UploadSlot) error {
	meta, err := s.objects.Head(ctx, slot.Key)
	if errors.Is(err, blob.ErrNotFound) {
		return libraryField("key", "Upload the manual before registering it.")
	}
	if err != nil {
		return libraryObjectUnavailable()
	}
	if meta.Bytes != slot.Bytes || meta.ContentType != slot.ContentType {
		return libraryField("key", "Uploaded content type or byte count differs from the slot.")
	}
	body, err := s.objects.Get(ctx, slot.Key)
	if errors.Is(err, blob.ErrNotFound) {
		return libraryField("key", "Upload the manual before registering it.")
	}
	if err != nil {
		return libraryObjectUnavailable()
	}
	defer func() { _ = body.Close() }()
	h := sha256.New()
	size, err := io.Copy(h, io.LimitReader(body, slot.Bytes+1))
	if err != nil {
		return libraryObjectUnavailable()
	}
	if size != slot.Bytes || !bytes.Equal(h.Sum(nil), slot.SHA256) {
		return libraryField("sha256", "The uploaded file differs from the declared digest.")
	}
	return nil
}

func validateManual(title, kind string, models []string) error {
	if err := validateManualTitle(title); err != nil {
		return err
	}
	if err := validateManualKind(kind); err != nil {
		return err
	}
	return validateModels(models)
}

func validateManualTitle(title string) error {
	if strings.TrimSpace(title) == "" || utf8.RuneCountInString(title) > 300 || strings.ContainsRune(title, 0) {
		return libraryField("title", "Provide a title of at most 300 characters.")
	}
	return nil
}
func validateManualKind(kind string) error {
	switch kind {
	case "service", "install", "wiring", "controls", "parts", "other":
		return nil
	default:
		return libraryField("kind", "Choose a supported manual kind.")
	}
}

func validateModels(models []string) error {
	if len(models) < 1 || len(models) > 20 {
		return libraryField("equipment_model_ids", "Choose between one and twenty models.")
	}
	for i, raw := range models {
		id, err := domain.ParseEquipmentModelID(raw)
		if err != nil {
			return libraryField("equipment_model_ids", "Choose valid equipment model IDs.")
		}
		models[i] = id.String()
	}
	return nil
}

func libraryField(field, message string) error {
	return &domain.ValidationError{Fields: []domain.FieldError{{Field: field, Message: message}}}
}

func (s *Library) UploadModel(ctx context.Context, who auth.Principal, id domain.EquipmentModelID) (domain.EquipmentModel, error) {
	if err := auth.Require(who, auth.ManageDocuments, auth.Resource{TenantID: who.TenantID}); err != nil {
		return domain.EquipmentModel{}, err
	}
	if err := s.libraryAvailable(false); err != nil {
		return domain.EquipmentModel{}, err
	}
	return s.repo.UploadModel(ctx, who.TenantID, id)
}

func (s *Library) Documents(ctx context.Context, who auth.Principal, filter domain.ManualFilter) (domain.ManualList, error) {
	if err := auth.Require(who, auth.SearchLibrary, auth.Resource{TenantID: who.TenantID}); err != nil {
		return domain.ManualList{}, err
	}
	if err := s.libraryAvailable(false); err != nil {
		return domain.ManualList{}, err
	}
	return s.repo.Manuals(ctx, who.TenantID.String(), filter)
}
func (s *Library) Document(ctx context.Context, who auth.Principal, id domain.DocumentID) (domain.Manual, error) {
	if err := auth.Require(who, auth.SearchLibrary, auth.Resource{TenantID: who.TenantID}); err != nil {
		return domain.Manual{}, err
	}
	if err := s.libraryAvailable(false); err != nil {
		return domain.Manual{}, err
	}
	return s.repo.Manual(ctx, who.TenantID.String(), id.String())
}
func (s *Library) Page(ctx context.Context, who auth.Principal, id domain.PageID) (domain.ManualPage, error) {
	if err := auth.Require(who, auth.SearchLibrary, auth.Resource{TenantID: who.TenantID}); err != nil {
		return domain.ManualPage{}, err
	}
	if err := s.libraryAvailable(true); err != nil {
		return domain.ManualPage{}, err
	}
	page, err := s.repo.ManualPage(ctx, who.TenantID.String(), id.String())
	if err != nil {
		return page, err
	}
	page.ImageURL, err = s.objects.PresignGet(ctx, page.ImageKey, uploadExpiry)
	if err != nil {
		return domain.ManualPage{}, libraryObjectUnavailable()
	}
	return page, nil
}
func (s *Library) Retry(ctx context.Context, who auth.Principal, id domain.DocumentID, key domain.IdempotencyKey) (domain.Manual, error) {
	if err := auth.Require(who, auth.ManageDocuments, auth.Resource{TenantID: who.TenantID}); err != nil {
		return domain.Manual{}, err
	}
	if err := s.libraryAvailable(false); err != nil {
		return domain.Manual{}, err
	}
	return s.repo.RetryManual(ctx, who.TenantID.String(), id.String(), key.String())
}
func (s *Library) Delete(ctx context.Context, who auth.Principal, id domain.DocumentID, requestID string) error {
	if err := auth.Require(who, auth.ManageDocuments, auth.Resource{TenantID: who.TenantID}); err != nil {
		return err
	}
	if err := s.libraryAvailable(false); err != nil {
		return err
	}
	return s.repo.DeleteManual(ctx, who, id, requestID)
}
func (s *Library) Patch(ctx context.Context, who auth.Principal, id domain.DocumentID, key domain.IdempotencyKey, version int, patch domain.ManualPatch) (domain.Manual, error) {
	if err := auth.Require(who, auth.ManageDocuments, auth.Resource{TenantID: who.TenantID}); err != nil {
		return domain.Manual{}, err
	}
	if err := s.libraryAvailable(false); err != nil {
		return domain.Manual{}, err
	}
	if patch.Kind == nil && patch.Title == nil && patch.ModelIDs == nil {
		return domain.Manual{}, domain.ErrValidation
	}
	if patch.Title != nil {
		if err := validateManualTitle(*patch.Title); err != nil {
			return domain.Manual{}, err
		}
	}
	if patch.Kind != nil {
		if err := validateManualKind(*patch.Kind); err != nil {
			return domain.Manual{}, err
		}
	}
	if patch.ModelIDs != nil {
		if err := validateModels(*patch.ModelIDs); err != nil {
			return domain.Manual{}, err
		}
	}
	return s.repo.UpdateManual(ctx, who.TenantID.String(), id.String(), key.String(), version, patch)
}

func (s *Library) libraryAvailable(needsObjects bool) error {
	if s == nil || s.repo == nil {
		return &domain.DegradedError{DegradedFeatures: []string{"library"}}
	}
	if needsObjects && s.objects == nil {
		return libraryObjectUnavailable()
	}
	return nil
}

func libraryObjectUnavailable() error {
	return &domain.DegradedError{DegradedFeatures: []string{"library_object_storage"}}
}
