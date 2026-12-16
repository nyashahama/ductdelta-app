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
	ID             AssetID
	Version        int
	Label, Linked  string
	Ready, Partial int
	Matches        []EquipmentModel
}
