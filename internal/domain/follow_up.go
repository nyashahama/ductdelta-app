package domain

// FollowUpInput records the technician's account of an unfinished visit.
type FollowUpInput struct {
	Result     string `json:"result"`
	Summary    string `json:"summary"`
	NextAction string `json:"next_action"`
	OwnerID    UserID `json:"owner_id"`
	UpdateBy   string `json:"update_by"`
}

type FollowUp struct {
	FollowUpInput
	JobID       JobID  `json:"job_id"`
	OwnerName   string `json:"owner_name"`
	OwnerActive bool   `json:"owner_active"`
	Overdue     bool   `json:"overdue"`
	Reference   string `json:"reference"`
	Site        string `json:"site"`
	Serial      string `json:"serial"`
}

type FollowUpOwner struct {
	ID   UserID `json:"id"`
	Name string `json:"name"`
}

type FollowUpState struct {
	Job     JobRecord       `json:"job"`
	Pending *FollowUp       `json:"pending"`
	Owners  []FollowUpOwner `json:"owners"`
}
