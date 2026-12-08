package domain

import "time"

// JobInput is the client-generated identity and original fields of a job.
type JobInput struct {
	ID            JobID    `json:"id"`
	AssetID       *AssetID `json:"asset_id,omitempty"`
	ReportedFault *string  `json:"reported_fault,omitempty"`
	AssignedTo    *UserID  `json:"assigned_to,omitempty"`
}

// JobRecord is a service job with its current assignment and version.
type JobRecord struct {
	ID            JobID      `json:"id"`
	AssetID       *AssetID   `json:"asset_id"`
	AssignedTo    *UserID    `json:"assigned_to"`
	ReportedFault *string    `json:"reported_fault"`
	Status        JobStatus  `json:"status"`
	ExternalRef   *string    `json:"external_ref"`
	OpenedAt      time.Time  `json:"opened_at"`
	ClosedAt      *time.Time `json:"closed_at"`
	Version       int        `json:"version"`

	// Priority participates in the keyset cursor. It is not part of the job resource.
	Priority int32 `json:"-"`
}

type JobCursor struct {
	Priority int32     `json:"r"`
	OpenedAt time.Time `json:"t"`
	ID       JobID     `json:"id"`
}

type JobFilter struct {
	Mine   bool
	Active bool
	Status JobStatus
	Asset  AssetID
	Before JobCursor
	Limit  int
}

type JobAction struct {
	ID      JobID
	Version int
	Key     IdempotencyKey
}

type JobUpdate struct {
	JobAction
	AssetID       *AssetID `json:"asset_id"`
	ReportedFault *string  `json:"reported_fault"`
	AssignedTo    *UserID  `json:"assigned_to"`
}
