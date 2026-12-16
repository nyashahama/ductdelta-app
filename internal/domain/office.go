package domain

// TechnicianChoice identifies an active company technician in the dispatch form.
type TechnicianChoice struct {
	ID          UserID
	Name, Email string
}

// OfficeSetup reports recorded facts, never whether a phone is ready offline.
type OfficeSetup struct {
	Technicians, Leads, Manuals, Partial, UnitsTotal, Assigned int
	Units                                                      []UnitCoverage
	Next                                                       AssetID
}

type UnitCoverage struct {
	ID               AssetID
	Version          int
	Label, Linked    string
	LinkedID         EquipmentModelID
	CompareRevisions bool
	Ready, Partial   int
	Matches          []EquipmentModel
}

// OfficeOverview counts work the current lead can open from the office.
// Inbox is personal. All other counts are for the company.
type OfficeOverview struct {
	Inbox, FollowUps, Due, Unreviewed int
	OpenJobs, Units, UnitGaps         int
}
