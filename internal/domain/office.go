package domain

// TechnicianChoice identifies an active company technician in the dispatch form.
type TechnicianChoice struct {
	ID          UserID
	Name, Email string
}
