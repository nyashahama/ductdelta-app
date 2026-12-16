package domain

import (
	"slices"
	"time"
)

type FixPart struct {
	PartNumber  string  `json:"part_number"`
	Description *string `json:"description"`
	Quantity    float64 `json:"quantity"`
}

type FixRefrigerant struct {
	Refrigerant string  `json:"refrigerant"`
	RecoveredLB float64 `json:"recovered_lb"`
	ChargedLB   float64 `json:"charged_lb"`
}

type FixInput struct {
	ServiceResult           ServiceResult    `json:"service_result,omitempty"`
	ID                      FixRecordID      `json:"id"`
	Symptom                 string           `json:"symptom,omitempty"`
	RootCause               string           `json:"root_cause"`
	Action                  string           `json:"action"`
	Notes                   *string          `json:"notes"`
	FaultCodes              []string         `json:"fault_codes"`
	AcceptedBrainConclusion bool             `json:"accepted_brain_conclusion"`
	PartsUsed               []FixPart        `json:"parts_used"`
	Refrigerant             []FixRefrigerant `json:"refrigerant"`
}

type FixClose struct {
	JobID            JobID
	SessionID        SessionID
	Key              IdempotencyKey
	Fix              FixInput
	ExpectedAssetID  *AssetID `json:",omitempty"`
	ExpectedFixCount *int     `json:",omitempty"`
}

// RepairConflict is the last confirmed work on a job, for comparing a
// waiting report. Only the technician allowed to close this job can see it.
type RepairConflict struct {
	JobID       JobID     `json:"job_id"`
	AssetID     AssetID   `json:"asset_id"`
	Status      JobStatus `json:"status"`
	ConfirmedAt time.Time `json:"confirmed_at"`
	RootCause   string    `json:"root_cause"`
	Action      string    `json:"action"`
}

type ConfirmedFix struct {
	FixInput
	JobID          JobID          `json:"job_id"`
	CurrentForJob  bool           `json:"current_for_job"`
	SessionID      *SessionID     `json:"session_id"`
	AssetID        AssetID        `json:"asset_id"`
	FSMSummary     string         `json:"fsm_summary"`
	BrainTopCauses []Hypothesis   `json:"brain_top_causes"`
	ConfirmedBy    UserID         `json:"confirmed_by"`
	ConfirmedAt    time.Time      `json:"confirmed_at"`
	EditableUntil  time.Time      `json:"editable_until"`
	ReviewedBy     *UserID        `json:"reviewed_by"`
	ReviewedAt     *time.Time     `json:"reviewed_at"`
	TeamNote       string         `json:"team_note,omitempty"`
	Outcome        Outcome        `json:"outcome"`
	OutcomeSource  *OutcomeSource `json:"outcome_source"`
	Callbacks      []FixCallback  `json:"callbacks"`
	Version        int            `json:"version"`
}

type FixCallback struct {
	LaterJobID JobID  `json:"later_job_id"`
	DaysAfter  int32  `json:"days_after"`
	Related    bool   `json:"related"`
	Rationale  string `json:"rationale"`
	DecidedBy  string `json:"decided_by"`
}

type FixFilter struct {
	Reviewed *bool
	Outcome  Outcome
	Cursor   FixRecordID
	Limit    int
}

type FixEdit struct {
	ID      FixRecordID
	Version int
	Key     IdempotencyKey
	Patch   FixPatch
}

type FixPatch struct {
	ServiceResult *ServiceResult      `json:"service_result,omitempty"`
	RootCause     *string             `json:"root_cause"`
	Action        *string             `json:"action"`
	Notes         FieldChange[string] `json:"notes"`
	FaultCodes    *[]string           `json:"fault_codes"`
	PartsUsed     *[]FixPart          `json:"parts_used"`
	Refrigerant   *[]FixRefrigerant   `json:"refrigerant"`
}

// ChangesEvidence compares values, including nested descriptions. The office
// submits the whole form even when the lead has changed just one field.
func (p FixPatch) ChangesEvidence(f FixInput) bool {
	sameText := func(a, b *string) bool { return a == b || a != nil && b != nil && *a == *b }
	samePart := func(a, b FixPart) bool {
		return a.PartNumber == b.PartNumber && a.Quantity == b.Quantity && sameText(a.Description, b.Description)
	}
	return p.ServiceResult != nil && *p.ServiceResult != f.ServiceResult ||
		p.RootCause != nil && *p.RootCause != f.RootCause ||
		p.Action != nil && *p.Action != f.Action ||
		p.Notes.Present && !sameText(p.Notes.Value, f.Notes) ||
		p.FaultCodes != nil && !slices.Equal(*p.FaultCodes, f.FaultCodes) ||
		p.PartsUsed != nil && !slices.EqualFunc(*p.PartsUsed, f.PartsUsed, samePart) ||
		p.Refrigerant != nil && !slices.Equal(*p.Refrigerant, f.Refrigerant)
}

type FixReview struct {
	ID              FixRecordID
	Version         int
	Key             IdempotencyKey
	OutcomeOverride Outcome
	Note            string
	TeamNote        *string `json:",omitempty"`
	Minutes         *int    `json:",omitempty"`
}

// ReviewEntry includes the private basis for the decision. It is never
// embedded in a service report or returned to technicians.
type ReviewEntry struct {
	Version  int
	Reviewer string
	At       time.Time
	Decision Outcome
	Note     string
	TeamNote string
	Minutes  *int
}
