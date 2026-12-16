package app

import (
	"context"
	"encoding/csv"
	"io"
	"strconv"
	"time"

	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/store"
)

func ImportTemplate(kind string, dst io.Writer) error {
	columns, ok := importColumns[kind]
	if !ok {
		return domain.ErrNotFound
	}
	return csv.NewWriter(dst).WriteAll([][]string{columns})
}

func (s *TenantData) WriteWorkOrders(ctx context.Context, p auth.Principal, dst io.Writer, from, through, requestID string) error {
	if err := dataAccess(p); err != nil {
		return err
	}
	if s == nil || s.repo == nil {
		return &domain.DegradedError{DegradedFeatures: []string{"tenant_data"}}
	}
	for _, date := range []string{from, through} {
		if date == "" {
			continue
		}
		if day, err := time.Parse(time.DateOnly, date); err != nil || day.Year() < 1 {
			return domain.ErrBadRequest
		}
	}
	if through != "" && from > through {
		return domain.ErrBadRequest
	}
	writer := csv.NewWriter(dst)
	if err := writer.Write([]string{
		"external_ref", "asset_external_ref", "site_external_ref", "site", "manufacturer", "model", "serial",
		"job_id", "source", "status", "assigned_email", "opened_at", "closed_at", "reported_fault", "resolution_notes",
		"report_count", "fix_id", "root_cause", "action", "parts_used", "notes", "outcome", "confirmed_at", "confirmed_by",
		"visit_result", "visit_summary", "next_action", "follow_up_owner", "customer_update_by", "service_result",
	}); err != nil {
		return err
	}
	count := 0
	err := s.repo.WorkOrders(ctx, p, from, through, requestID, func(row store.WorkOrderRow) error {
		count++
		if count > maxCSVRows {
			return &domain.ValidationError{Fields: []domain.FieldError{{Field: "from", Message: "More than 50,000 work orders. Choose a shorter date range."}}}
		}
		return writeSpreadsheetRow(writer, []string{
			row.Reference, row.Asset, row.SiteRef, row.Site, row.Make, row.Model, row.Serial,
			row.JobID, row.Source, row.Status, row.AssignedEmail, csvDate(&row.Opened), csvDate(row.Closed), row.Fault, row.HistoricalNotes,
			strconv.Itoa(row.Reports), row.FixID, row.Cause, row.Action, row.Parts, row.Notes, row.Outcome, csvDate(row.Confirmed), row.ConfirmedBy,
			row.VisitResult, row.VisitSummary, row.NextAction, row.FollowUpOwner, row.UpdateBy,
			string(domain.ServiceResult(row.ServiceResult).ForHandoff(&row.Notes)),
		})
	})
	if err != nil {
		return err
	}
	writer.Flush()
	return writer.Error()
}

func csvDate(t *time.Time) string {
	if t == nil {
		return ""
	}
	return t.UTC().Format(time.RFC3339Nano)
}
