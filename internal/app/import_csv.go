package app

import (
	"bufio"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/csv"
	"errors"
	"fmt"
	"io"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/store"
)

const maxCSVBytes = 50 << 20
const maxCSVRows = 50000
const maxCSVRowBytes = 10 << 10
const csvBatchSize = 500

var importColumns = map[string][]string{
	"sites":  {"external_ref", "name", "address"},
	"assets": {"external_ref", "site_external_ref", "manufacturer", "model", "serial", "refrigerant", "installed_on"},
	"jobs":   {"external_ref", "asset_external_ref", "opened_at", "closed_at", "reported_fault", "resolution_notes", "assigned_email"},
}
var requiredImportColumns = map[string]int{"sites": 2, "assets": 4, "jobs": 3}
var refrigerantCode = regexp.MustCompile(`^R-?[0-9A-Z]+$`)

func (s *TenantDataWorker) RunImport(ctx context.Context, job domain.ImportJob, final bool) error {
	err := s.processImport(ctx, job)
	if errors.Is(err, domain.ErrNotFound) {
		return nil
	}
	if err != nil && !errors.Is(err, domain.ErrStoragePressure) && (final || errors.Is(err, ErrInvalidImportFile)) {
		state, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		defer cancel()
		reason := "The CSV import did not finish after automatic retries."
		if errors.Is(err, ErrInvalidImportFile) {
			reason = err.Error()
		}
		return errors.Join(err, s.repo.FailImport(state, job, reason))
	}
	return err
}

func (s *TenantDataWorker) processImport(ctx context.Context, job domain.ImportJob) error {
	record, progress, slot, zone, err := s.repo.StartImport(ctx, job)
	if err != nil || record.Status != "running" {
		return err
	}
	location, err := time.LoadLocation(zone)
	if err != nil {
		return err
	}
	file, digest, err := s.downloadCSV(ctx, slot)
	if err != nil {
		return err
	}
	defer removeTenantDataTemp(file)
	if err := s.repo.ConfirmImportSource(ctx, job, digest); err != nil {
		if errors.Is(err, store.ErrUploadDigestMismatch) {
			return fmt.Errorf("%w: could not match the source bytes. Upload the intended CSV and run a new dry run", ErrInvalidImportFile)
		}
		return err
	}
	if err := checkCSVStructure(file); err != nil {
		return err
	}
	input := csvInput(file)

	input.FieldsPerRecord = -1
	header, err := input.Read()
	if err != nil {
		return fmt.Errorf("%w: a UTF-8 header row is required", ErrInvalidImportFile)
	}
	columns, err := validateImportHeader(record.Kind, header)
	if err != nil {
		return err
	}
	seen := make(map[string]bool)
	serials := make(map[string]bool)
	var processed int
	batch := make([]domain.ImportRow, 0, csvBatchSize)
	committed := progress.Processed
	for {
		offset := input.InputOffset()
		fields, err := input.Read()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return fmt.Errorf("%w: malformed CSV data near row %d", ErrInvalidImportFile, processed+2)
		}
		processed++
		if processed > maxCSVRows {
			return fmt.Errorf("%w: CSVs can contain at most %d data rows", ErrInvalidImportFile, maxCSVRows)
		}
		row := domain.ImportRow{Number: processed + 1, Fields: fields}
		if input.InputOffset()-offset > maxCSVRowBytes {
			row.Error = "Row exceeds the 10 KB limit."
		} else if len(fields) != len(header) {
			row.Error = "Row has a different number of columns from the header."
		} else {
			row = parseImportRow(record.Kind, row, columns, location)
			if row.Error == "" && seen[row.ExternalRef] {
				row.Error = "External reference appears more than once in this file."
			}
			if row.Error == "" && row.Serial != "" {
				serialKey := strings.ToLower(row.Manufacturer) + "\x00" + row.Serial
				if serials[serialKey] {
					row.Error = "Serial appears more than once for this manufacturer."
				}
				serials[serialKey] = true
			}
			seen[row.ExternalRef] = true
		}
		if processed <= progress.Processed {
			continue
		}
		batch = append(batch, row)
		if len(batch) == csvBatchSize {
			if err := s.repo.ImportBatch(ctx, job, record, batch, committed); err != nil {
				return err
			}
			committed += len(batch)
			batch = batch[:0]
		}
	}
	if len(batch) > 0 {
		if err := s.repo.ImportBatch(ctx, job, record, batch, committed); err != nil {
			return err
		}
	}
	current, err := s.repo.Import(ctx, job.TenantID, job.ImportID)
	if err != nil {
		return err
	}
	var report *string
	if current.RowsRejected != nil && *current.RowsRejected > 0 {
		key := "t/" + job.TenantID.String() + "/imports/" + job.ImportID.String() + "_errors.csv"
		if err := s.importErrorReport(ctx, job, key, header); err != nil {
			return err
		}
		report = &key
	}
	return s.repo.CompleteImport(ctx, job, report)
}

func (s *TenantDataWorker) downloadCSV(ctx context.Context, slot store.UploadSlot) (*os.File, []byte, error) {
	if slot.Bytes < 1 || slot.Bytes > maxCSVBytes || slot.ContentType != "text/csv" {
		return nil, nil, fmt.Errorf("%w: upload a CSV within 50 MiB", ErrInvalidImportFile)
	}
	body, err := s.objects.Get(ctx, slot.Key)
	if err != nil {
		return nil, nil, err
	}
	defer func() { _ = body.Close() }()
	file, err := os.CreateTemp("", "ductdelta-import-*.csv")
	if err != nil {
		return nil, nil, err
	}
	hash := sha256.New()
	size, err := io.Copy(io.MultiWriter(file, hash), io.LimitReader(body, slot.Bytes+1))
	if err == nil && size != slot.Bytes {
		err = fmt.Errorf("%w: uploaded size differs from the upload slot", ErrInvalidImportFile)
	}
	if err == nil {
		_, err = file.Seek(0, io.SeekStart)
	}
	if err != nil {
		removeTenantDataTemp(file)
		return nil, nil, err
	}
	return file, hash.Sum(nil), nil
}

func csvInput(r io.Reader) *csv.Reader {
	buffer := bufio.NewReader(r)
	if prefix, err := buffer.Peek(3); err == nil && bytes.Equal(prefix, []byte{0xef, 0xbb, 0xbf}) {
		_, _ = buffer.Discard(3)
	}
	return csv.NewReader(buffer)
}

func checkCSVStructure(file *os.File) error {
	reader := csvInput(file)
	reader.FieldsPerRecord = -1
	for records := 0; ; records++ {
		fields, err := reader.Read()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return fmt.Errorf("%w: malformed CSV data near row %d", ErrInvalidImportFile, records+1)
		}
		if records > maxCSVRows {
			return fmt.Errorf("%w: CSVs can contain at most %d data rows", ErrInvalidImportFile, maxCSVRows)
		}
		for _, field := range fields {
			if !utf8.ValidString(field) || strings.ContainsRune(field, 0) {
				return fmt.Errorf("%w: the CSV contains invalid UTF-8 or a NUL character", ErrInvalidImportFile)
			}
		}
	}
	_, err := file.Seek(0, io.SeekStart)
	return err
}

func validateImportHeader(kind string, header []string) (map[string]int, error) {
	allowed := importColumns[kind]
	columns := make(map[string]int, len(header))
	for i, name := range header {
		if !containsImportColumn(allowed, name) {
			return nil, fmt.Errorf("%w: the header contains an unsupported column", ErrInvalidImportFile)
		}
		if _, duplicate := columns[name]; duplicate {
			return nil, fmt.Errorf("%w: the header contains a duplicate column", ErrInvalidImportFile)
		}
		columns[name] = i
	}
	for _, name := range allowed[:requiredImportColumns[kind]] {
		if _, ok := columns[name]; !ok {
			return nil, fmt.Errorf("%w: the header is missing %s", ErrInvalidImportFile, name)
		}
	}
	return columns, nil
}
func containsImportColumn(columns []string, name string) bool {
	for _, column := range columns {
		if column == name {
			return true
		}
	}
	return false
}

func parseImportRow(kind string, row domain.ImportRow, columns map[string]int, zone *time.Location) domain.ImportRow {
	value := func(name string) string {
		if i, ok := columns[name]; ok {
			return strings.TrimSpace(row.Fields[i])
		}
		return ""
	}
	row.ExternalRef = value("external_ref")
	if row.ExternalRef == "" {
		row.Error = "External reference is required."
		return row
	}
	size := func(s string, limit int) bool { return utf8.RuneCountInString(s) <= limit }
	switch kind {
	case "sites":
		row.Name, row.Address = value("name"), value("address")
		if row.Name == "" || !size(row.Name, 200) || !size(row.Address, 500) {
			row.Error = "Site name is required. Limit name to 200 and address to 500 characters."
		}
	case "assets":
		row.SiteRef, row.Manufacturer, row.Model = value("site_external_ref"), value("manufacturer"), value("model")
		row.Refrigerant, row.InstalledOn, row.Serial = value("refrigerant"), value("installed_on"), value("serial")
		switch {
		case row.SiteRef == "" || row.Manufacturer == "" || row.Model == "" || !size(row.Manufacturer, 100) || !size(row.Model, 100) || !size(row.Serial, 100):
			row.Error = "Site reference, manufacturer and model are required. Limit manufacturer, model and serial to 100 characters."
		case row.Refrigerant != "" && !refrigerantCode.MatchString(row.Refrigerant):
			row.Error = "Refrigerant does not match the expected format."
		case row.InstalledOn != "":
			if _, err := time.Parse(time.DateOnly, row.InstalledOn); err != nil {
				row.Error = "Installation date must use YYYY-MM-DD."
			}
		}
	case "jobs":
		row.AssetRef, row.ReportedFault, row.ResolutionNotes = value("asset_external_ref"), value("reported_fault"), value("resolution_notes")
		row.AssignedEmail = value("assigned_email")
		row.OpenedAt, row.ClosedAt = importTime(value("opened_at"), zone), importTime(value("closed_at"), zone)
		if row.AssetRef == "" || row.OpenedAt == nil || value("closed_at") != "" && row.ClosedAt == nil ||
			row.ClosedAt != nil && row.ClosedAt.Before(*row.OpenedAt) || !size(row.ReportedFault, 2000) || !size(row.ResolutionNotes, 4000) {
			row.Error = "Provide an asset reference, a valid opening date and a closing date at or after it. Limit fault and resolution text to 2000 and 4000 characters."
		} else if row.ClosedAt == nil && (row.AssignedEmail == "" || row.ReportedFault == "" || row.ResolutionNotes != "") {
			row.Error = "Open work orders need assigned_email and reported_fault. Leave resolution_notes blank."
		}
	}
	return row
}

func importTime(value string, zone *time.Location) *time.Time {
	v, err := time.Parse(time.RFC3339, value)
	if err != nil {
		v, err = time.ParseInLocation(time.DateOnly, value, zone)
	}
	if err != nil {
		return nil
	}
	return &v
}

func (s *TenantDataWorker) importErrorReport(ctx context.Context, job domain.ImportJob, key string, header []string) error {
	file, err := os.CreateTemp("", "ductdelta-import-errors-*.csv")
	if err != nil {
		return err
	}
	defer removeTenantDataTemp(file)
	writer := csv.NewWriter(file)
	if err := writer.Write(append(append([]string{"row_number"}, header...), "error")); err != nil {
		return err
	}
	err = s.repo.ImportErrors(ctx, job, func(row int, fields []string, reason string) error {
		cells := make([]string, len(header)+2)
		cells[0], cells[len(cells)-1] = strconv.Itoa(row), reason
		copy(cells[1:len(cells)-1], fields)
		return writeSpreadsheetRow(writer, cells)
	})
	if err != nil {
		return err
	}
	writer.Flush()
	if err := writer.Error(); err != nil {
		return err
	}
	if _, err := file.Seek(0, io.SeekStart); err != nil {
		return err
	}
	return s.objects.UploadStream(ctx, key, "text/csv", file)
}

// CSV quoting protects separators, but spreadsheets may still evaluate a
// leading formula. This applies only to downloads, never the stored record.
func writeSpreadsheetRow(writer *csv.Writer, cells []string) error {
	for i, cell := range cells {
		first, _ := utf8.DecodeRuneInString(strings.TrimSpace(cell))
		if strings.ContainsRune("=+-@＝＋－＠", first) || strings.HasPrefix(cell, "\t") ||
			strings.HasPrefix(cell, "\r") || strings.HasPrefix(cell, "\n") {
			cells[i] = "'" + cell
		}
	}
	return writer.Write(cells)
}
