package domain

import "time"

// ReviewCursor preserves the order of evidence flags, confirmation time and ID.
type ReviewCursor struct {
	Priority    int         `json:"p"`
	ConfirmedAt time.Time   `json:"at"`
	ID          FixRecordID `json:"id"`
}

type ReviewFilter struct {
	Reviewed *bool
	Outcome  Outcome
	Search   string
	After    ReviewCursor
	Limit    int
}

// ReviewItem is the lead's summary. A check note can also explain why
// verification was impossible. It does not establish a successful repair.
type ReviewItem struct {
	ReviewCursor
	JobID                               JobID
	Reference, Site, Unit, Serial       string
	Technician, Reviewer, Cause, Action string
	AgeDays                             int
	Outcome                             Outcome
	Source                              OutcomeSource
	Reviewed, CheckNote, Repeat         bool
	Withheld, Unanswered                bool
}
