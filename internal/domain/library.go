package domain

import (
	"encoding/json"
	"strconv"
	"time"
)

type ManualInput struct {
	ID       string   `json:"id"`
	Key      string   `json:"key"`
	Title    string   `json:"title"`
	Kind     string   `json:"kind"`
	ModelIDs []string `json:"equipment_model_ids"`
}
type Manual struct {
	ID              string          `json:"id"`
	Title           string          `json:"title"`
	Kind            string          `json:"kind"`
	Status          string          `json:"status"`
	FailureReason   *string         `json:"failure_reason"`
	PageCount       *int            `json:"page_count"`
	PagesDone       int             `json:"pages_done"`
	PagesFailed     int             `json:"pages_failed"`
	FailedPages     []int           `json:"failed_pages"`
	EquipmentModels json.RawMessage `json:"equipment_models"`
	Version         int             `json:"version"`
	CreatedAt       time.Time       `json:"created_at"`
}
type ManualList struct {
	Items      []Manual `json:"items"`
	NextCursor *string  `json:"next_cursor"`
}

type ManualFilter struct {
	Model, Status, BeforeID string
	Limit                   int
}

type ManualPatch struct {
	Title    *string   `json:"title"`
	Kind     *string   `json:"kind"`
	ModelIDs *[]string `json:"equipment_model_ids"`
}

type ManualPage struct {
	ID            string   `json:"id"`
	DocumentID    string   `json:"document_id"`
	DocumentTitle string   `json:"document_title"`
	Number        int      `json:"number"`
	Kind          string   `json:"kind"`
	Text          string   `json:"text"`
	ImageKey      string   `json:"-"`
	ImageURL      string   `json:"image_url"`
	Warnings      []string `json:"warnings"`
}

type IngestSource struct {
	Key           string
	Bytes         int64
	SHA256        []byte
	UsesBatch     bool
	PreparedImage *string
	PreparedText  string
}

type PageFault struct {
	Code           string   `json:"code"`
	Meaning        string   `json:"meaning"`
	ProbableCauses []string `json:"probable_causes"`
}
type PagePart struct {
	Number      string `json:"part_number"`
	Description string `json:"description"`
}
type ProcessedPage struct {
	Text, TextSource, Kind string
	Warnings               []string
	Faults                 []PageFault
	Parts                  []PagePart
}

func PageImageKey(tenant, document string, number int) string {
	return "t/" + tenant + "/pages/" + document + "/" + strconv.Itoa(number) + ".png"
}

type IngestDocument struct {
	Tenant     string `json:"tenant_id"`
	Document   string `json:"document_id"`
	Generation int    `json:"generation"`
}

func (IngestDocument) Kind() string { return "ingest_document" }

type ProcessPage struct {
	Tenant     string `json:"tenant_id"`
	Document   string `json:"document_id"`
	Page       string `json:"page_id" river:"unique"`
	Number     int    `json:"page_number"`
	Generation int    `json:"generation" river:"unique"`
}

func (ProcessPage) Kind() string { return "process_page" }

type ManualBatchTenantCycle struct {
	Tenant TenantID `json:"tenant_id" river:"unique"`
}

func (ManualBatchTenantCycle) Kind() string { return "manual_batch_tenant_cycle" }

type FinishDocument IngestDocument

func (FinishDocument) Kind() string { return "finish_document" }

type EmbedPage struct {
	Tenant string `json:"tenant_id"`
	Page   string `json:"page_id" river:"unique"`
}

func (EmbedPage) Kind() string { return "embed_page" }

type DeleteDocumentObjects struct {
	Tenant    string `json:"tenant_id"`
	Document  string `json:"document_id"`
	SourceKey string `json:"source_key"`
	PageCount int    `json:"page_count"`
}

func (DeleteDocumentObjects) Kind() string { return "delete_document_objects" }
