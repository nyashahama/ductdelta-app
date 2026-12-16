package domain

// StaffChoice identifies a person in an authorized office selector.
type StaffChoice struct {
	ID          UserID
	Name, Email string
}

// ManualContact resolves the saved owner to an active member of the office.
type ManualContact struct {
	ID        UserID
	Name      string
	Role      string
	Automatic bool
	Version   int
}

// OfficeSetup reports recorded facts, never whether a phone is ready offline.
type OfficeSetup struct {
	Contact                                                    ManualContact
	Contacts                                                   []StaffChoice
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
	Contact                           ManualContact
	Inbox, FollowUps, Due, Unreviewed int
	OpenJobs, Units, UnitGaps         int
}
