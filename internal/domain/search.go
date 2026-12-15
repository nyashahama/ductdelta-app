package domain

type SearchRequest struct {
	Query            string
	EquipmentModelID *EquipmentModelID
	Kinds            []string
	Limit            int
	// A technician's library search treats a selected model as a hard filter.
	// Diagnosis may widen retrieval to other models from the same manufacturer.
	ManualLookup bool
}
type PageHit struct {
	PageID     PageID     `json:"page_id"`
	DocumentID DocumentID `json:"document_id"`
	Title      string     `json:"document_title"`
	PageNumber int        `json:"number"`
	Kind       string     `json:"kind"`
	Snippet    string     `json:"snippet"`
	Score      float64    `json:"score"`
}
type FaultMatch struct {
	ID             FaultCodeID `json:"id"`
	DocumentID     DocumentID  `json:"document_id"`
	Title          string      `json:"document_title"`
	PageID         PageID      `json:"page_id"`
	PageNumber     int         `json:"page_number"`
	Code           string      `json:"code"`
	Meaning        string      `json:"meaning"`
	ProbableCauses []string    `json:"probable_causes"`
}
type PartMatch struct {
	ID          PartID     `json:"id"`
	DocumentID  DocumentID `json:"document_id"`
	Title       string     `json:"document_title"`
	PageID      PageID     `json:"page_id"`
	PageNumber  int        `json:"page_number"`
	PartNumber  string     `json:"part_number"`
	Description string     `json:"description"`
}
type SearchResult struct {
	EquipmentModelID *EquipmentModelID `json:"equipment_model_id,omitempty"`
	Hits             []PageHit         `json:"hits"`
	FaultCodes       []FaultMatch      `json:"fault_codes"`
	Parts            []PartMatch       `json:"parts"`
}
