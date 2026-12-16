package app

import (
	"fmt"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/store"
	"testing"
	"time"
)

func visitCases(n int) (domain.VisitRange, []visitRow, store.VisitEvidence) {
	start := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	e := store.VisitEvidence{Start: start, End: start.AddDate(0, 0, 42), Now: start.AddDate(0, 0, 132), Until: start.AddDate(0, 0, 132)}
	var calls []visitRow
	for i := range n {
		at := start.AddDate(0, 0, i)
		code := fmt.Sprint(i)
		v := domain.ServiceVisit{Ref: "V" + code, Order: "W" + code, Unit: "U" + code, Opened: at, Closed: at.Add(2 * time.Hour)}
		calls = append(calls, visitRow{ServiceVisit: v, Eligible: true, Family: "Fans", Difficulty: "routine"})
	}
	return domain.VisitRange{Expected: n, Complete: true}, calls, e
}

func TestVisitReportReconcilesTwentyEligibleCalls(t *testing.T) {
	period, visits, e := visitCases(20)
	for i, v := range visits[:15] {
		id := domain.JobID{byte(i + 1)}
		e.Jobs = append(e.Jobs, store.VisitOrder{ID: id, Reference: v.Order, Unit: v.Unit, Opened: v.Opened, Created: v.Opened.Add(time.Minute), Imported: true})
		if i >= 10 {
			continue
		}
		accepted := v.Opened.Add(30 * time.Minute)
		e.Sessions = append(e.Sessions, store.VisitSession{Job: id, Started: v.Opened, Card: i < 9, Abandoned: i == 9, Accepted: &accepted, Calls: 3, Unsettled: 1, Micros: 101001, Requests: 1})
		e.Fixes = append(e.Fixes, store.VisitFix{Job: id, ID: domain.FixRecordID{byte(i + 1)}, Confirmed: v.Closed, Reviews: 2, Minutes: 5, MissingMinutes: 1})
	}
	visits[14].Unit = "different"
	visits[19].Unit = ""
	e.Reopened = []store.VisitReopen{{Job: e.Jobs[0].ID, Fix: e.Fixes[0].ID, Version: 2, Kind: domain.ReopenSameFault, At: e.Start.AddDate(0, 0, 15)}}
	report, err := compareVisits(period, visits, e)
	if err != nil {
		t.Fatal(err)
	}
	if report.Eligible != 20 || len(report.Rows) != 20 || len(report.Unmatched) != 1 {
		t.Fatalf("missing work or hidden gaps: %+v", report)
	}
	for i, want := range map[int]string{0: "guided", 9: "attempted", 10: "no_guidance", 14: "unlinked", 15: "external_only", 19: "unlinked"} {
		if got := report.Rows[i].Use; got != want {
			t.Errorf("visit %d use %q, want %q", i, got, want)
		}
	}
	r := report.Rows[0]
	if r.Related30.State != domain.WindowReturn || r.Related30.Ref == "" || r.Micros != 101001 || r.Minutes != 5 || r.MissingMinutes != 1 || r.CauseSeconds == nil || *r.CauseSeconds != 1800 || r.Requests != 1 {
		t.Fatalf("wrong evidence %+v", r)
	}
	if report.Rows[1].Any30.State != domain.WindowGap || report.Rows[14].Any30.State != domain.WindowGap {
		t.Fatal("missing or mismatched units silently improved results")
	}
}

func TestVisitReportCountsEachSessionOnlyOnceAcrossReopens(t *testing.T) {
	p, v, e := visitCases(2)
	v[1].Order, v[1].Unit, v[1].ReturnOf, v[1].Relation = v[0].Order, v[0].Unit, v[0].Ref, domain.VisitUnrelated
	j := store.VisitOrder{ID: domain.JobID{1}, Reference: v[0].Order, Unit: v[0].Unit, Opened: v[0].Opened}
	e.Jobs = []store.VisitOrder{j}
	e.Sessions = []store.VisitSession{{Job: j.ID, Started: v[1].Opened, Card: true, Calls: 1, Micros: 123}}
	result, err := compareVisits(p, v, e)
	if err != nil || result.Rows[0].Calls != 0 || result.Rows[1].Calls != 1 || result.Rows[0].Any30.State != domain.WindowReturn || result.Rows[0].Related30.State != domain.WindowClear {
		t.Fatalf("reused order %+v %v", result, err)
	}
	v[0].Closed = v[1].Opened.Add(time.Hour)
	result, err = compareVisits(p, v, e)
	if err != nil || len(result.UnassignedSessions) != 1 || result.Rows[0].Calls != 0 || result.Rows[1].Calls != 0 {
		t.Fatalf("ambiguous visit charged twice: %+v %v", result, err)
	}
}

func TestVisitReportWithholdsNegativeFindingsOnMissingOrConflictingEvidence(t *testing.T) {
	p, v, e := visitCases(1)
	p.Expected = 2
	out, err := compareVisits(p, v, e)
	if err != nil || out.Rows[0].Related90.State != domain.WindowGap {
		t.Fatalf("missing calls: %+v %v", out, err)
	}
	p.Expected = 1
	j := store.VisitOrder{ID: domain.JobID{1}, Reference: v[0].Order, Unit: v[0].Unit, Opened: v[0].Opened}
	e.Jobs = []store.VisitOrder{j}
	e.Fixes = []store.VisitFix{{ID: domain.FixRecordID{1}, Job: j.ID, Confirmed: v[0].Closed, Source: domain.OutcomeLead, Outcome: domain.OutcomeCallback}}
	out, err = compareVisits(p, v, e)
	if err != nil || out.Rows[0].Related90.State == domain.WindowClear || out.Rows[0].Related30.State == domain.WindowReturn {
		t.Fatalf("invented date or cleared a callback: %+v %v", out, err)
	}
	v[0].Closed = e.Until.Add(time.Hour)
	if _, err = compareVisits(p, v, e); err == nil {
		t.Fatal("accepted data after cutoff")
	}
}

func TestVisitReportKeepsUnmatchedIdentifiersOnEvidenceOutsideCohort(t *testing.T) {
	p, v, e := visitCases(2)
	p.Expected = 1
	v[1].Eligible = false
	e.Jobs = []store.VisitOrder{{ID: domain.JobID{2}, Reference: v[1].Order, Unit: "other", Opened: v[1].Opened}}
	out, err := compareVisits(p, v, e)
	if err != nil || out.Rows[1].Unit != v[1].Unit || out.Rows[0].Related30.State != domain.WindowGap {
		t.Fatalf("lost reason for mismatch: %+v %v", out.Rows, err)
	}
}

func BenchmarkVisitComparison(b *testing.B) {
	p, v, e := visitCases(5000)
	for i := range v {
		v[i].Opened = e.Start.Add(time.Duration(i) * time.Minute)
		v[i].Closed = v[i].Opened.Add(time.Hour)
	}
	b.ResetTimer()
	for b.Loop() {
		r, err := compareVisits(p, v, e)
		if err != nil || r.Eligible != len(v) {
			b.Fatal(err)
		}
	}
}

func TestVisitReportRetainsPriorCallbackUnderLaterApproval(t *testing.T) {
	p, v, e := visitCases(1)
	j := store.VisitOrder{ID: domain.JobID{1}, Reference: v[0].Order, Unit: v[0].Unit, Opened: v[0].Opened}
	e.Jobs = []store.VisitOrder{j}
	e.Fixes = []store.VisitFix{
		{ID: domain.FixRecordID{1}, Job: j.ID, Confirmed: v[0].Closed.Add(-time.Hour), Source: domain.OutcomeLead, Outcome: domain.OutcomeCallback},
		{ID: domain.FixRecordID{2}, Job: j.ID, Confirmed: v[0].Closed, Source: domain.OutcomeLead, Outcome: domain.OutcomeHeld},
	}
	out, err := compareVisits(p, v, e)
	if err != nil || out.Rows[0].Related90.State != domain.WindowUnresolved {
		t.Fatalf("lost the first report: %v %v", out.Rows, err)
	}
}
