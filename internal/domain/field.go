package domain

import "time"

// JobInput is the client-generated identity and original fields of a job.
type JobInput struct {
	ExternalRef   *string  `json:"external_ref,omitempty"`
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
	Details       *JobLinks  `json:"details,omitempty"`

	// Priority participates in the keyset cursor. It is not part of the job resource.
	Priority int32 `json:"-"`
}

// JobView determines which ordering a job cursor can resume.
type JobView string

const (
	JobQueue   JobView = ""
	JobDay     JobView = "day"
	JobHistory JobView = "history"
)

type JobCursor struct {
	Priority int32     `json:"r"`
	At       time.Time `json:"t"`
	ID       JobID     `json:"id"`
	View     JobView   `json:"v,omitempty"`
}

// Cursor follows completion time for past visits on Day and in History.
func (j JobRecord) Cursor(view JobView) JobCursor {
	at := j.OpenedAt
	if view != JobQueue && j.ClosedAt != nil {
		at = *j.ClosedAt
	}
	return JobCursor{Priority: j.Priority, At: at, ID: j.ID, View: view}
}

type JobFilter struct {
	Query   string
	Details bool
	Mine    bool
	Active  bool
	View    JobView
	Status  JobStatus
	Asset   AssetID
	Before  JobCursor
	Limit   int
}

type JobAction struct {
	SameFault bool `json:"same_fault,omitempty"`
	ID        JobID
	Version   int
	Key       IdempotencyKey
}

type JobUpdate struct {
	JobAction
	AssetID       *AssetID `json:"asset_id"`
	ReportedFault *string  `json:"reported_fault"`
	AssignedTo    *UserID  `json:"assigned_to"`
}

type JobDetail struct {
	JobRecord
	JobLinks
}

// JobLinks contains the same related records for a job on its own or in a workday.
type JobLinks struct {
	Assignee       *JobAssignee     `json:"assignee,omitempty"`
	Asset          *AssetRecord     `json:"asset"`
	Session        *SessionHeader   `json:"session"`
	EndedDiagnoses []EndedDiagnosis `json:"ended_diagnoses,omitempty"`
	FixRecordID    *FixRecordID     `json:"fix_record_id"`
	FixRecordIDs   []FixRecordID    `json:"fix_record_ids"`
}

type JobAssignee struct {
	ID     UserID `json:"id"`
	Name   string `json:"name"`
	Active bool   `json:"active"`
}

// EndedDiagnosis locates a read-only visit. Fetch the notes through the session itself.
type EndedDiagnosis struct {
	ID      SessionID `json:"id"`
	JobID   JobID     `json:"job_id"`
	EndedAt time.Time `json:"ended_at"`
	Reason  string    `json:"reason"`
}

type SessionHeader struct {
	ID        SessionID     `json:"id"`
	JobID     JobID         `json:"job_id"`
	Status    SessionStatus `json:"status"`
	CreatedAt time.Time     `json:"created_at"`
	StepCount int64         `json:"step_count"`
}
