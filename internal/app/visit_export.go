package app

import (
	"encoding/csv"
	"fmt"
	"io"
	"strconv"
	"strings"
	"time"

	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/store"
)

var comparisonColumns = []string{
	"kind", "visit_ref", "external_ref", "asset_external_ref", "opened_at", "closed_at",
	"family", "difficulty", "eligible", "return_of", "relation", "in_scope", "activity",
	"job_id", "order_imported_at", "active_follow_up", "report_ids", "report_outcomes", "outcome_sources",
	"any_30", "any_30_ref", "related_30", "related_30_ref", "related_90", "related_90_ref", "mature_30", "mature_90",
	"sessions", "abandoned", "lead_requests", "session_to_accepted_seconds", "charged_calls", "cost_usd", "unsettled",
	"reviews", "review_minutes", "missing_minutes_count", "session_id", "cohort_from", "cohort_through", "company_zone",
	"history_cutoff_exclusive", "declared_complete", "expected_eligible", "eligible_in_file", "generated_at", "source_sha256",
}

type visitCells map[string]string

func (r VisitReport) WriteCSV(dst io.Writer) error {
	zone := r.Now.Location()
	writer := csv.NewWriter(dst)
	if err := writer.Write(comparisonColumns); err != nil {
		return err
	}
	write := func(c visitCells) error {
		c["cohort_from"], c["cohort_through"] = r.Period.From, r.Period.Through
		c["history_cutoff_exclusive"], c["company_zone"] = csvDate(&r.Until, zone), zone.String()
		c["declared_complete"] = strconv.FormatBool(r.Period.Complete)
		c["expected_eligible"], c["eligible_in_file"] = strconv.Itoa(r.Period.Expected), strconv.Itoa(r.Eligible)
		c["generated_at"], c["source_sha256"] = csvDate(&r.Now, zone), r.Digest
		row := make([]string, len(comparisonColumns))
		for i, k := range comparisonColumns {
			row[i] = c[k]
		}
		return writeSpreadsheetRow(writer, row)
	}
	for _, v := range r.Rows {
		if err := write(v.cells(zone)); err != nil {
			return err
		}
	}
	for _, v := range r.Reopenings {
		if err := write(eventCells("reopening", v, zone)); err != nil {
			return err
		}
	}
	for _, job := range r.Unmatched {
		c := visitCells{"kind": "unmatched_order", "external_ref": job.Reference, "asset_external_ref": job.Unit, "opened_at": csvDate(&job.Opened, zone)}
		c.job(job, zone)
		if err := write(c); err != nil {
			return err
		}
	}
	for _, s := range r.UnassignedSessions {
		var v ComparedVisit
		v.addSession(s)
		c := v.cells(zone)
		c["kind"], c["session_id"], c["job_id"], c["opened_at"] = "unassigned_session", s.ID.String(), s.Job.String(), csvDate(&s.Started, zone)
		if err := write(c); err != nil {
			return err
		}
	}
	for _, f := range r.UnassignedFixes {
		c := visitCells{"kind": "unassigned_report", "job_id": f.Job.String(), "closed_at": csvDate(&f.Confirmed, zone),
			"reviews": strconv.Itoa(f.Reviews), "review_minutes": strconv.Itoa(f.Minutes), "missing_minutes_count": strconv.Itoa(f.MissingMinutes)}
		c.reports([]store.VisitFix{f})
		if err := write(c); err != nil {
			return err
		}
	}
	writer.Flush()
	return writer.Error()
}

func eventCells(kind string, v domain.ServiceVisit, zone *time.Location) visitCells {
	c := visitCells{"kind": kind, "visit_ref": v.Ref, "external_ref": v.Order, "asset_external_ref": v.Unit,
		"opened_at": csvDate(&v.Opened, zone), "relation": string(v.Relation), "return_of": v.ReturnOf}
	if !v.Closed.IsZero() {
		c["closed_at"] = csvDate(&v.Closed, zone)
	}
	return c
}

func (c visitCells) job(j store.VisitOrder, zone *time.Location) {
	if j.ID.IsZero() {
		return
	}
	c["job_id"], c["active_follow_up"] = j.ID.String(), strconv.FormatBool(j.FollowUp)
	if j.Imported {
		c["order_imported_at"] = csvDate(&j.Created, zone)
	}
}

func (c visitCells) reports(fixes []store.VisitFix) {
	var ids, outcomes, sources []string
	for _, fix := range fixes {
		ids = append(ids, fix.ID.String())
		outcomes = append(outcomes, string(fix.Outcome))
		sources = append(sources, string(fix.Source))
	}
	c["report_ids"], c["report_outcomes"], c["outcome_sources"] = strings.Join(ids, "|"), strings.Join(outcomes, "|"), strings.Join(sources, "|")
}

func (v ComparedVisit) cells(zone *time.Location) visitCells {
	c := eventCells("visit", v.ServiceVisit, zone)
	c.job(v.Job, zone)
	c.reports(v.Fixes)
	c["family"], c["difficulty"], c["eligible"] = v.Family, v.Difficulty, strconv.FormatBool(v.Eligible)
	c["in_scope"], c["activity"] = strconv.FormatBool(v.InScope), v.Use
	if v.InScope {
		c["any_30"], c["any_30_ref"] = string(v.Any30.State), v.Any30.Ref
		c["related_30"], c["related_30_ref"] = string(v.Related30.State), v.Related30.Ref
		c["related_90"], c["related_90_ref"] = string(v.Related90.State), v.Related90.Ref
		c["mature_30"], c["mature_90"] = strconv.FormatBool(v.Any30.Mature), strconv.FormatBool(v.Related90.Mature)
	}
	c["sessions"], c["abandoned"], c["lead_requests"] = strconv.Itoa(v.Sessions), strconv.Itoa(v.Abandoned), strconv.Itoa(v.Requests)
	c["charged_calls"], c["cost_usd"], c["unsettled"] = strconv.Itoa(v.Calls), VisitUSD(v.Micros), strconv.Itoa(v.Unsettled)
	if v.CauseSeconds != nil {
		c["session_to_accepted_seconds"] = strconv.FormatInt(*v.CauseSeconds, 10)
	}
	c["reviews"], c["review_minutes"], c["missing_minutes_count"] = strconv.Itoa(v.Reviews), strconv.Itoa(v.Minutes), strconv.Itoa(v.MissingMinutes)
	return c
}

func VisitUSD(micros int64) string {
	return fmt.Sprintf("%d.%06d", micros/1000000, micros%1000000)
}
