package app

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/csv"
	"errors"
	"fmt"
	"io"
	"slices"
	"strings"
	"time"
	"unicode"

	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
)

// Leave room for multipart framing below the HTTP limit.
const MaxVisitFileBytes = 900 << 10
const maxVisits = 5000

var visitColumns = []string{"visit_ref", "external_ref", "asset_external_ref", "opened_at", "closed_at", "family", "difficulty", "eligible", "return_of", "relation"}

func WriteVisitTemplate(dst io.Writer) error {
	return csv.NewWriter(dst).WriteAll([][]string{visitColumns})
}

type visitRow struct {
	domain.ServiceVisit
	Family, Difficulty string
	Eligible           bool
}

func visitError(row int, message string) error {
	if row != 0 {
		message = fmt.Sprintf("Row %d. %s", row, message)
	}
	return &domain.ValidationError{Fields: []domain.FieldError{{Field: "visits", Message: message}}}
}

// Partial imports can erase a callback. Reject the entire comparison until
// each row and its links can be accounted for, in any input order.
func readVisits(data []byte) ([]visitRow, error) {
	if len(data) > MaxVisitFileBytes {
		return nil, visitError(0, "Choose a CSV no larger than 900 KiB.")
	}
	reader := csvInput(bytes.NewReader(data))
	header, err := reader.Read()
	if err != nil || !slices.Equal(header, visitColumns) {
		return nil, visitError(1, "Use the visit template headings in their original order.")
	}
	var visits []visitRow
	byRef := make(map[string]domain.ServiceVisit)
	for row := 2; ; row++ {
		fields, err := reader.Read()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return nil, visitError(row, "Check the number of columns and quotation marks.")
		}
		if len(visits) >= maxVisits {
			return nil, visitError(row, "Use at most 5,000 visits.")
		}
		v, err := parseVisit(row, fields)
		if err != nil {
			return nil, err
		}
		if _, found := byRef[v.Ref]; found {
			return nil, visitError(row, "Use a unique visit_ref for each visit, including reopened orders.")
		}
		byRef[v.Ref] = v.ServiceVisit
		visits = append(visits, v)
	}
	if len(visits) == 0 {
		return nil, visitError(0, "Add at least one visit to the file.")
	}
	for i, v := range visits {
		if v.ReturnOf == "" {
			continue
		}
		parent, ok := byRef[v.ReturnOf]
		if !ok || parent.Unit == "" || parent.Unit != v.Unit || parent.Relation == domain.VisitPaperwork ||
			parent.Closed.IsZero() || !v.Opened.After(parent.Closed) {
			return nil, visitError(i+2, "Return_of must identify an earlier closed visit on the same unit.")
		}
	}
	return visits, nil
}

func parseVisit(row int, f []string) (visitRow, error) {
	var v visitRow
	for i, s := range f {
		if !optionalFieldText(&s, 160) || strings.IndexFunc(s, unicode.IsControl) >= 0 {
			return v, visitError(row, "Keep each field on one line with at most 160 characters.")
		}
		f[i] = strings.TrimSpace(s)
	}
	v.Ref, v.Order, v.Unit, v.Family, v.Difficulty, v.ReturnOf = f[0], f[1], f[2], f[5], f[6], f[8]
	if v.Ref == "" {
		return v, visitError(row, "Add a visit_ref.")
	}
	var err error
	v.Opened, err = time.Parse(time.RFC3339, f[3])
	if err != nil || v.Opened.Year() < 1 {
		return v, visitError(row, "Use an opening time with a UTC offset, such as 2026-02-02T09:00:00+02:00.")
	}
	if f[4] != "" {
		v.Closed, err = time.Parse(time.RFC3339, f[4])
		if err != nil || v.Closed.Before(v.Opened) {
			return v, visitError(row, "Use a closing time with an offset, on or after opening. Leave it blank for an open visit.")
		}
	}
	if v.Family == "" {
		v.Family = "Unknown"
	}
	if v.Difficulty != "routine" && v.Difficulty != "complex" && v.Difficulty != "unknown" {
		return v, visitError(row, "Use routine, complex or unknown for difficulty.")
	}
	if f[7] != "yes" && f[7] != "no" {
		return v, visitError(row, "Mark every visit eligible with yes or no.")
	}
	v.Eligible = f[7] == "yes"
	v.Relation = domain.VisitRelation(f[9])
	switch v.Relation {
	case domain.VisitSameFault, domain.VisitUnrelated, domain.VisitPlanned:
		if v.ReturnOf == "" {
			return v, visitError(row, "Add the earlier visit_ref under return_of, or set relation to unknown.")
		}
	case domain.VisitPaperwork:
		if v.Eligible {
			return v, visitError(row, "Paperwork is not an eligible site visit.")
		}
	case domain.VisitUnclassified:
	default:
		return v, visitError(row, "Choose unknown, planned, same_fault, unrelated or paperwork.")
	}
	return v, nil
}

func (s *TenantData) CompareVisits(ctx context.Context, p auth.Principal, period domain.VisitRange, data []byte, requestID string) (VisitReport, error) {
	if err := dataAccess(p); err != nil {
		return VisitReport{}, err
	}
	if s == nil || s.repo == nil {
		return VisitReport{}, &domain.DegradedError{DegradedFeatures: []string{"tenant_data"}}
	}
	if period.Expected < 1 || period.Expected > maxVisits {
		return VisitReport{}, visitError(0, "Enter the number of eligible visits from the office system, from 1 to 5,000.")
	}
	visits, err := readVisits(data)
	if err != nil {
		return VisitReport{}, err
	}
	orders := make([]string, 0, len(visits))
	for _, v := range visits {
		if v.Order != "" {
			orders = append(orders, v.Order)
		}
	}
	evidence, err := s.repo.VisitEvidence(ctx, p, period, orders)
	if err != nil {
		return VisitReport{}, err
	}
	report, err := compareVisits(period, visits, evidence)
	if err != nil {
		return VisitReport{}, err
	}
	report.Digest = fmt.Sprintf("%x", sha256.Sum256(data))
	if err := s.repo.AuditVisitComparison(ctx, p, period, report.Digest, report.Eligible, requestID); err != nil {
		return VisitReport{}, err
	}
	return report, nil
}
