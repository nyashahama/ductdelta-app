package domain

import "time"

type ImportRequest struct {
	ID      ImportID  `json:"id"`
	Kind    string    `json:"kind"`
	FileKey UploadKey `json:"file_key"`
	Mode    string    `json:"mode"`
}

type ImportRecord struct {
	ID                ImportID  `json:"id"`
	Kind              string    `json:"kind"`
	Mode              string    `json:"mode"`
	Status            string    `json:"status"`
	FileKey           UploadKey `json:"-"`
	ErrorReportKey    *string   `json:"-"`
	ErrorReportURL    *string   `json:"error_report_url"`
	RowsTotal         *int      `json:"rows_total"`
	RowsCreated       *int      `json:"rows_created"`
	RowsUpdated       *int      `json:"rows_updated"`
	RowsRejected      *int      `json:"rows_rejected"`
	WithoutSerial     *int      `json:"rows_without_serial,omitempty"`
	MissingSerialRows []int     `json:"missing_serial_rows,omitempty"`
	FailureReason     *string   `json:"failure_reason,omitempty"`
}
type ExportRequest struct {
	ID ExportID `json:"id"`
}
type ExportRecord struct {
	ID            ExportID   `json:"id"`
	Status        string     `json:"status"`
	FailureReason *string    `json:"failure_reason"`
	ArchiveKey    *string    `json:"-"`
	ArchiveSHA256 *string    `json:"archive_sha256,omitempty"`
	DownloadURL   *string    `json:"download_url"`
	CreatedAt     time.Time  `json:"created_at"`
	FinishedAt    *time.Time `json:"finished_at"`
	ExpiresAt     *time.Time `json:"expires_at"`
}
type ExportList struct {
	Items      []ExportRecord `json:"items"`
	NextCursor *string        `json:"next_cursor"`
}

type ImportJob struct {
	TenantID TenantID `json:"tenant_id"`
	ImportID ImportID `json:"import_id"`
}

func (ImportJob) Kind() string { return "run_import" }

type ExportJob struct {
	TenantID TenantID `json:"tenant_id"`
	ExportID ExportID `json:"export_id"`
}

func (ExportJob) Kind() string { return "run_export" }

type ImportRow struct {
	Number                                                                                                                               int
	Fields                                                                                                                               []string
	ExternalRef, Name, Address, SiteRef, Manufacturer, Model, Serial, Refrigerant, InstalledOn, AssetRef, ReportedFault, ResolutionNotes string
	AssignedEmail                                                                                                                        string
	OpenedAt, ClosedAt                                                                                                                   *time.Time
	Error                                                                                                                                string
}

type ImportProgress struct {
	Processed, Created, Updated, Rejected int
}

type ArchiveFile struct {
	Key, Name, Kind, ContentType string
	Bytes                        int64
	SHA256                       []byte // Optional for historical media.
}
