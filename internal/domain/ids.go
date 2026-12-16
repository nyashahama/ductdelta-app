package domain

import (
	"fmt"

	"github.com/google/uuid"
)

type (
	TenantID         uuid.UUID
	UserID           uuid.UUID
	AuthSessionID    uuid.UUID
	ManufacturerID   uuid.UUID
	EquipmentModelID uuid.UUID
	SiteID           uuid.UUID
	AssetID          uuid.UUID
	DocumentID       uuid.UUID
	PageID           uuid.UUID
	FaultCodeID      uuid.UUID
	PartID           uuid.UUID
	JobID            uuid.UUID
	SessionID        uuid.UUID
	LeadRequestID    uuid.UUID
	EventID          uuid.UUID
	FixRecordID      uuid.UUID
	ImportID         uuid.UUID
	ExportID         uuid.UUID
	AttemptID        uuid.UUID
	IdempotencyKey   uuid.UUID
	UploadKey        string
)

func parseID[T ~[16]byte](text string) (T, error) {
	id, err := uuid.Parse(text)
	if len(text) != 36 || err != nil || id == uuid.Nil {
		return T{}, fmt.Errorf("%w: expected a nonzero UUID", ErrBadRequest)
	}
	return T(id), nil
}

func unmarshalID[T ~[16]byte](id *T, text []byte) error {
	parsed, err := parseID[T](string(text))
	if err == nil {
		*id = parsed
	}
	return err
}

func ParseTenantID(text string) (TenantID, error)    { return parseID[TenantID](text) }
func (id TenantID) String() string                   { return uuid.UUID(id).String() }
func (id TenantID) IsZero() bool                     { return uuid.UUID(id) == uuid.Nil }
func (id TenantID) MarshalText() ([]byte, error)     { return uuid.UUID(id).MarshalText() }
func (id *TenantID) UnmarshalText(text []byte) error { return unmarshalID(id, text) }

func ParseUserID(text string) (UserID, error)      { return parseID[UserID](text) }
func (id UserID) String() string                   { return uuid.UUID(id).String() }
func (id UserID) IsZero() bool                     { return uuid.UUID(id) == uuid.Nil }
func (id UserID) MarshalText() ([]byte, error)     { return uuid.UUID(id).MarshalText() }
func (id *UserID) UnmarshalText(text []byte) error { return unmarshalID(id, text) }

func ParseAuthSessionID(text string) (AuthSessionID, error) { return parseID[AuthSessionID](text) }
func (id AuthSessionID) String() string                     { return uuid.UUID(id).String() }
func (id AuthSessionID) IsZero() bool                       { return uuid.UUID(id) == uuid.Nil }
func (id AuthSessionID) MarshalText() ([]byte, error)       { return uuid.UUID(id).MarshalText() }
func (id *AuthSessionID) UnmarshalText(text []byte) error   { return unmarshalID(id, text) }

func ParseManufacturerID(text string) (ManufacturerID, error) { return parseID[ManufacturerID](text) }
func (id ManufacturerID) String() string                      { return uuid.UUID(id).String() }
func (id ManufacturerID) IsZero() bool                        { return uuid.UUID(id) == uuid.Nil }
func (id ManufacturerID) MarshalText() ([]byte, error)        { return uuid.UUID(id).MarshalText() }
func (id *ManufacturerID) UnmarshalText(text []byte) error    { return unmarshalID(id, text) }

func ParseEquipmentModelID(text string) (EquipmentModelID, error) {
	return parseID[EquipmentModelID](text)
}
func (id EquipmentModelID) String() string                   { return uuid.UUID(id).String() }
func (id EquipmentModelID) IsZero() bool                     { return uuid.UUID(id) == uuid.Nil }
func (id EquipmentModelID) MarshalText() ([]byte, error)     { return uuid.UUID(id).MarshalText() }
func (id *EquipmentModelID) UnmarshalText(text []byte) error { return unmarshalID(id, text) }

func ParseSiteID(text string) (SiteID, error)      { return parseID[SiteID](text) }
func (id SiteID) String() string                   { return uuid.UUID(id).String() }
func (id SiteID) IsZero() bool                     { return uuid.UUID(id) == uuid.Nil }
func (id SiteID) MarshalText() ([]byte, error)     { return uuid.UUID(id).MarshalText() }
func (id *SiteID) UnmarshalText(text []byte) error { return unmarshalID(id, text) }

func ParseAssetID(text string) (AssetID, error)     { return parseID[AssetID](text) }
func (id AssetID) String() string                   { return uuid.UUID(id).String() }
func (id AssetID) IsZero() bool                     { return uuid.UUID(id) == uuid.Nil }
func (id AssetID) MarshalText() ([]byte, error)     { return uuid.UUID(id).MarshalText() }
func (id *AssetID) UnmarshalText(text []byte) error { return unmarshalID(id, text) }

func ParseDocumentID(text string) (DocumentID, error)  { return parseID[DocumentID](text) }
func (id DocumentID) String() string                   { return uuid.UUID(id).String() }
func (id DocumentID) IsZero() bool                     { return uuid.UUID(id) == uuid.Nil }
func (id DocumentID) MarshalText() ([]byte, error)     { return uuid.UUID(id).MarshalText() }
func (id *DocumentID) UnmarshalText(text []byte) error { return unmarshalID(id, text) }

func ParsePageID(text string) (PageID, error)      { return parseID[PageID](text) }
func (id PageID) String() string                   { return uuid.UUID(id).String() }
func (id PageID) IsZero() bool                     { return uuid.UUID(id) == uuid.Nil }
func (id PageID) MarshalText() ([]byte, error)     { return uuid.UUID(id).MarshalText() }
func (id *PageID) UnmarshalText(text []byte) error { return unmarshalID(id, text) }

func ParseFaultCodeID(text string) (FaultCodeID, error) { return parseID[FaultCodeID](text) }
func (id FaultCodeID) String() string                   { return uuid.UUID(id).String() }
func (id FaultCodeID) IsZero() bool                     { return uuid.UUID(id) == uuid.Nil }
func (id FaultCodeID) MarshalText() ([]byte, error)     { return uuid.UUID(id).MarshalText() }
func (id *FaultCodeID) UnmarshalText(text []byte) error { return unmarshalID(id, text) }

func ParsePartID(text string) (PartID, error)      { return parseID[PartID](text) }
func (id PartID) String() string                   { return uuid.UUID(id).String() }
func (id PartID) IsZero() bool                     { return uuid.UUID(id) == uuid.Nil }
func (id PartID) MarshalText() ([]byte, error)     { return uuid.UUID(id).MarshalText() }
func (id *PartID) UnmarshalText(text []byte) error { return unmarshalID(id, text) }

func ParseJobID(text string) (JobID, error)       { return parseID[JobID](text) }
func (id JobID) String() string                   { return uuid.UUID(id).String() }
func (id JobID) IsZero() bool                     { return uuid.UUID(id) == uuid.Nil }
func (id JobID) MarshalText() ([]byte, error)     { return uuid.UUID(id).MarshalText() }
func (id *JobID) UnmarshalText(text []byte) error { return unmarshalID(id, text) }

func ParseSessionID(text string) (SessionID, error)   { return parseID[SessionID](text) }
func (id SessionID) String() string                   { return uuid.UUID(id).String() }
func (id SessionID) IsZero() bool                     { return uuid.UUID(id) == uuid.Nil }
func (id SessionID) MarshalText() ([]byte, error)     { return uuid.UUID(id).MarshalText() }
func (id *SessionID) UnmarshalText(text []byte) error { return unmarshalID(id, text) }

func ParseLeadRequestID(text string) (LeadRequestID, error) { return parseID[LeadRequestID](text) }
func (id LeadRequestID) String() string                     { return uuid.UUID(id).String() }
func (id LeadRequestID) IsZero() bool                       { return uuid.UUID(id) == uuid.Nil }
func (id LeadRequestID) MarshalText() ([]byte, error)       { return uuid.UUID(id).MarshalText() }
func (id *LeadRequestID) UnmarshalText(text []byte) error   { return unmarshalID(id, text) }

func ParseEventID(text string) (EventID, error)     { return parseID[EventID](text) }
func (id EventID) String() string                   { return uuid.UUID(id).String() }
func (id EventID) IsZero() bool                     { return uuid.UUID(id) == uuid.Nil }
func (id EventID) MarshalText() ([]byte, error)     { return uuid.UUID(id).MarshalText() }
func (id *EventID) UnmarshalText(text []byte) error { return unmarshalID(id, text) }

func ParseFixRecordID(text string) (FixRecordID, error) { return parseID[FixRecordID](text) }
func (id FixRecordID) String() string                   { return uuid.UUID(id).String() }
func (id FixRecordID) IsZero() bool                     { return uuid.UUID(id) == uuid.Nil }
func (id FixRecordID) MarshalText() ([]byte, error)     { return uuid.UUID(id).MarshalText() }
func (id *FixRecordID) UnmarshalText(text []byte) error { return unmarshalID(id, text) }

func ParseImportID(text string) (ImportID, error)    { return parseID[ImportID](text) }
func (id ImportID) String() string                   { return uuid.UUID(id).String() }
func (id ImportID) IsZero() bool                     { return uuid.UUID(id) == uuid.Nil }
func (id ImportID) MarshalText() ([]byte, error)     { return uuid.UUID(id).MarshalText() }
func (id *ImportID) UnmarshalText(text []byte) error { return unmarshalID(id, text) }

func ParseExportID(text string) (ExportID, error)    { return parseID[ExportID](text) }
func (id ExportID) String() string                   { return uuid.UUID(id).String() }
func (id ExportID) IsZero() bool                     { return uuid.UUID(id) == uuid.Nil }
func (id ExportID) MarshalText() ([]byte, error)     { return uuid.UUID(id).MarshalText() }
func (id *ExportID) UnmarshalText(text []byte) error { return unmarshalID(id, text) }

func ParseAttemptID(text string) (AttemptID, error)   { return parseID[AttemptID](text) }
func (id AttemptID) String() string                   { return uuid.UUID(id).String() }
func (id AttemptID) IsZero() bool                     { return uuid.UUID(id) == uuid.Nil }
func (id AttemptID) MarshalText() ([]byte, error)     { return uuid.UUID(id).MarshalText() }
func (id *AttemptID) UnmarshalText(text []byte) error { return unmarshalID(id, text) }

func ParseIdempotencyKey(text string) (IdempotencyKey, error) { return parseID[IdempotencyKey](text) }
func (id IdempotencyKey) String() string                      { return uuid.UUID(id).String() }
func (id IdempotencyKey) IsZero() bool                        { return uuid.UUID(id) == uuid.Nil }
func (id IdempotencyKey) MarshalText() ([]byte, error)        { return uuid.UUID(id).MarshalText() }
func (id *IdempotencyKey) UnmarshalText(text []byte) error    { return unmarshalID(id, text) }
