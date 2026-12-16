package domain

import (
	"encoding/json"
	"time"
)

// FieldChange preserves the difference between an omitted field and an explicit null.
type FieldChange[T any] struct {
	Present bool
	Value   *T
}

func (c *FieldChange[T]) UnmarshalJSON(data []byte) error {
	c.Present = true
	return json.Unmarshal(data, &c.Value)
}

type SiteInput struct {
	ID      SiteID  `json:"id"`
	Name    string  `json:"name"`
	Address *string `json:"address"`
}

type SiteRecord struct {
	SiteInput
	ExternalRef *string `json:"external_ref"`
	Version     int     `json:"version"`
}

type SiteUpdate struct {
	ID      SiteID              `json:"-"`
	Version int                 `json:"-"`
	Key     IdempotencyKey      `json:"-"`
	Name    *string             `json:"name"`
	Address FieldChange[string] `json:"address"`
}

type SiteFilter struct {
	Query  string
	Before SiteID
	Limit  int
}

type AssetInput struct {
	ID                AssetID           `json:"id"`
	SiteID            SiteID            `json:"site_id"`
	EquipmentModelID  *EquipmentModelID `json:"equipment_model_id"`
	ManufacturerText  string            `json:"manufacturer_text"`
	ModelText         string            `json:"model_text"`
	Serial            *string           `json:"serial"`
	Refrigerant       *string           `json:"refrigerant"`
	Voltage           *string           `json:"voltage"`
	InstalledOn       *string           `json:"installed_on"`
	NameplatePhotoKey *UploadKey        `json:"nameplate_photo_key"`
}

type AssetRecord struct {
	AssetInput
	EquipmentModel *EquipmentModel `json:"equipment_model"`
	SiteName       string          `json:"site_name"`
	SiteAddress    *string         `json:"site_address"`
	SiteVersion    int             `json:"site_version"`
	HasManuals     bool            `json:"has_manuals"`
	ExternalRef    *string         `json:"external_ref"`
	Version        int             `json:"version"`
}

type EquipmentModel struct {
	ID           EquipmentModelID `json:"id"`
	Manufacturer string           `json:"manufacturer"`
	Family       string           `json:"family"`
	Kind         string           `json:"kind"`
}

type EquipmentModelInput struct {
	EquipmentModel
	ModelPattern string `json:"model_pattern"`
}

type AssetFilter struct {
	Site         SiteID
	Query        string
	Manufacturer string
	Serial       string
	Before       AssetID
	Limit        int
}

type AssetDetail struct {
	AssetRecord
	History []AssetHistory `json:"history"`
}

type AssetHistory struct {
	JobID         JobID          `json:"job_id"`
	CanOpenJob    bool           `json:"can_open_job"`
	JobVersion    int            `json:"job_version,omitempty"`
	OpenedAt      time.Time      `json:"opened_at"`
	Status        JobStatus      `json:"status"`
	ReportedFault *string        `json:"reported_fault"`
	RootCause     *string        `json:"root_cause"`
	Outcome       *Outcome       `json:"outcome"`
	OutcomeSource *OutcomeSource `json:"outcome_source,omitempty"`
	FixRecordID   *FixRecordID   `json:"fix_record_id,omitempty"`
	SessionID     *SessionID     `json:"session_id,omitempty"`
}

type AssetUpdate struct {
	ID               AssetID                       `json:"-"`
	Version          int                           `json:"-"`
	Key              IdempotencyKey                `json:"-"`
	SiteID           *SiteID                       `json:"site_id"`
	EquipmentModelID FieldChange[EquipmentModelID] `json:"equipment_model_id"`
	ManufacturerText *string                       `json:"manufacturer_text"`
	ModelText        *string                       `json:"model_text"`
	Serial           FieldChange[string]           `json:"serial"`
	Refrigerant      FieldChange[string]           `json:"refrigerant"`
	Voltage          FieldChange[string]           `json:"voltage"`
	InstalledOn      FieldChange[string]           `json:"installed_on"`
}
