package app

import (
	"bytes"
	"encoding/csv"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/store"
)

func TestVisitReportExportAccountsForEverySource(t *testing.T) {
	p, v, e := visitCases(2)
	v[0].Family = " =2+1"
	v[0].Unit = "@unit"
	v[1].Eligible = false
	j := store.VisitOrder{ID: domain.JobID{1}, Reference: v[0].Order, Unit: v[0].Unit, Opened: v[0].Opened, Created: v[0].Opened.Add(time.Hour), Imported: true}
	other := store.VisitOrder{ID: domain.JobID{2}, Reference: "=HIDDEN", Unit: "@other", Opened: v[1].Opened}
	e.Jobs = []store.VisitOrder{j, other}
	e.Sessions = []store.VisitSession{{Job: j.ID, Started: v[0].Opened, Card: true, Micros: 832109, Calls: 2, Unsettled: 1}, {Job: other.ID, Started: v[0].Opened, Abandoned: true}}
	e.Fixes = []store.VisitFix{{Job: j.ID, ID: domain.FixRecordID{3}, Confirmed: v[0].Closed, Source: domain.OutcomeLead, Outcome: domain.OutcomeCallback, Minutes: 11}, {Job: other.ID, ID: domain.FixRecordID{4}, Confirmed: v[1].Closed}}
	e.Reopened = []store.VisitReopen{{Job: j.ID, Fix: e.Fixes[0].ID, Version: 6, At: v[1].Opened, Kind: domain.ReopenSameFault}}
	report, err := compareVisits(p, v, e)
	if err != nil {
		t.Fatal(err)
	}
	var buf bytes.Buffer
	if err := report.WriteCSV(&buf); err != nil {
		t.Fatal(err)
	}
	rows, err := csv.NewReader(bytes.NewReader(buf.Bytes())).ReadAll()
	if err != nil || len(rows) != 7 {
		t.Fatalf("lost evidence: %v %d", err, len(rows))
	}
	value := func(i int, key string) string {
		t.Helper()
		k := slices.Index(rows[0], key)
		if k < 0 {
			t.Fatalf("no column %q", key)
		}
		return rows[i][k]
	}
	for k, want := range map[string]string{"family": "' =2+1", "asset_external_ref": "'@unit", "activity": "guided", "cost_usd": "0.832109", "unsettled": "1", "review_minutes": "11", "related_30": "return_recorded", "eligible_in_file": "1", "expected_eligible": "2", "job_id": j.ID.String(), "report_ids": e.Fixes[0].ID.String()} {
		if got := value(1, k); got != want {
			t.Errorf("%s=%q; want %q", k, got, want)
		}
	}
	if value(2, "in_scope") != "false" || value(2, "related_30") != "" || !strings.Contains(buf.String(), "'=HIDDEN") {
		t.Fatal("misleading out-of-cohort data or spreadsheet formula")
	}
	for _, kind := range []string{"unmatched_order", "reopening", "unassigned_session", "unassigned_report"} {
		if !strings.Contains(buf.String(), kind+",") {
			t.Fatalf("missing %s", kind)
		}
	}
}

func TestVisitReportSummariesKeepImmatureCalls(t *testing.T) {
	p, v, e := visitCases(42)
	e.Until = e.End
	for i := range v {
		if i%2 == 0 {
			v[i].Difficulty = "complex"
		}
	}
	r, err := compareVisits(p, v, e)
	if err != nil {
		t.Fatal(err)
	}
	summary := r.Summary()
	if len(summary.Groups) != 2 || summary.All.Calls != 42 || summary.All.Any30.Clear != 12 || summary.All.Any30.Pending != 30 || summary.All.Related90.Pending != 42 || summary.All.External != 42 {
		t.Fatalf("day 42 denominator lost: %+v", summary)
	}
}
