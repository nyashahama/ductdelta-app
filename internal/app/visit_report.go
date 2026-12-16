package app

import (
	"fmt"
	"slices"
	"sort"
	"time"

	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/store"
)

type VisitReport struct {
	Digest             string
	Period             domain.VisitRange
	Now, Until         time.Time
	Eligible           int
	UnassignedSessions []store.VisitSession
	UnassignedFixes    []store.VisitFix
	Rows               []ComparedVisit
	Unmatched          []store.VisitOrder
	Reopenings         []domain.ServiceVisit
}

type ComparedVisit struct {
	visitRow
	domain.VisitObservation
	InScope                                         bool
	Use                                             string
	Job                                             store.VisitOrder
	Fixes                                           []store.VisitFix
	Sessions, Abandoned, Calls, Unsettled, Requests int
	Micros                                          int64
	Minutes, MissingMinutes, Reviews                int
	CauseSeconds                                    *int64
}

func compareVisits(period domain.VisitRange, visits []visitRow, e store.VisitEvidence) (VisitReport, error) {
	result := VisitReport{Period: period, Now: e.Now, Until: e.Until, Rows: make([]ComparedVisit, len(visits))}
	orders := make(map[string]store.VisitOrder)
	byJob := make(map[domain.JobID][]*ComparedVisit)
	for _, job := range e.Jobs {
		if job.Reference != "" {
			orders[job.Reference] = job
		}
	}
	history := domain.VisitHistory{Through: e.Until}
	for i, v := range visits {
		if !v.Opened.Before(e.Until) || !v.Closed.Before(e.Until) {
			return VisitReport{}, visitError(i+2, "Choose a history end date that includes every time in the file.")
		}
		row := &result.Rows[i]
		row.visitRow = v
		row.InScope = v.Eligible && !v.Opened.Before(e.Start) && v.Opened.Before(e.End)
		if row.InScope {
			result.Eligible++
		}
		job, found := orders[v.Order]
		event := v.ServiceVisit
		switch {
		case v.Order == "" || v.Unit == "":
			row.Use = "unlinked"
		case !found:
			row.Use = "external_only"
		case job.Unit != v.Unit:
			row.Use = "unlinked"
			event.Unit = "" // Either unit could be wrong.
		default:
			row.Job = job
			row.Use = "no_guidance"
			if v.Relation != domain.VisitPaperwork {
				byJob[job.ID] = append(byJob[job.ID], row)
			}
		}
		history.Visits = append(history.Visits, event)
	}
	history.Complete = period.Complete && period.Expected == result.Eligible && result.Eligible > 0
	for _, job := range e.Jobs {
		if len(byJob[job.ID]) == 0 && !job.Opened.Before(e.Start) {
			result.Unmatched = append(result.Unmatched, job)
			history.Visits = append(history.Visits, domain.ServiceVisit{Ref: "Job " + job.ID.String(), Unit: job.Unit, Opened: job.Opened, Relation: domain.VisitGap})
		}
	}
	for _, s := range e.Sessions {
		if v := visitAt(byJob[s.Job], s.Started); v != nil {
			v.addSession(s)
		} else {
			result.UnassignedSessions = append(result.UnassignedSessions, s)
		}
	}
	linked := map[domain.FixRecordID]string{}
	for _, fix := range e.Fixes {
		if v := visitAt(byJob[fix.Job], fix.Confirmed); v != nil {
			v.Fixes = append(v.Fixes, fix)
			v.Reviews += fix.Reviews
			v.Minutes += fix.Minutes
			v.MissingMinutes += fix.MissingMinutes
			linked[fix.ID] = v.Ref
		} else {
			result.UnassignedFixes = append(result.UnassignedFixes, fix)
		}
	}
	result.Reopenings = officeReturns(e, linked)
	history.Visits = append(history.Visits, result.Reopenings...)
	result.observe(history)
	return result, nil
}

func (result *VisitReport) observe(history domain.VisitHistory) {
	evidence := history.Visits
	units := make(map[string][]domain.ServiceVisit)
	for _, v := range evidence {
		if v.Relation != domain.VisitPaperwork {
			units[v.Unit] = append(units[v.Unit], v)
		}
	}
	// Unlinked visits can affect any unit. Look at just the first such
	// gap after closure, since it blocks both overlapping negative claims.
	unlinked := units[""]
	slices.SortStableFunc(unlinked, func(a, b domain.ServiceVisit) int { return a.Opened.Compare(b.Opened) })
	for i := range result.Rows {
		row := &result.Rows[i]
		if row.InScope {
			v := evidence[i]
			history.Visits = units[v.Unit]
			if v.Unit != "" && len(unlinked) > 0 {
				k := sort.Search(len(unlinked), func(k int) bool { return unlinked[k].Opened.After(v.Closed) })
				if k < len(unlinked) {
					history.Visits = append(history.Visits, unlinked[k])
				}
			}
			row.VisitObservation = history.Observe(v)
			row.protectCallback()
		}
	}
}

// Only attribute activity with one matching unit, order and time interval.
func visitAt(rows []*ComparedVisit, at time.Time) *ComparedVisit {
	var match *ComparedVisit
	for _, r := range rows {
		if at.Before(r.Opened) || !r.Closed.IsZero() && at.After(r.Closed) {
			continue
		}
		if match != nil {
			return nil
		}
		match = r
	}
	return match
}

func (r *ComparedVisit) addSession(s store.VisitSession) {
	r.Sessions++
	r.Calls += s.Calls
	r.Unsettled += s.Unsettled
	r.Micros += s.Micros
	r.Requests += s.Requests
	if s.Card {
		r.Use = "guided"
	} else if r.Use != "guided" {
		r.Use = "attempted"
	}
	if s.Abandoned {
		r.Abandoned++
	}
	if r.CauseSeconds == nil && s.Accepted != nil && !s.Accepted.Before(s.Started) && (r.Closed.IsZero() || !s.Accepted.After(r.Closed)) {
		seconds := int64(s.Accepted.Sub(s.Started) / time.Second)
		r.CauseSeconds = &seconds
	}
}

func officeReturns(e store.VisitEvidence, linked map[domain.FixRecordID]string) []domain.ServiceVisit {
	jobs := map[domain.JobID]store.VisitOrder{}
	for _, j := range e.Jobs {
		jobs[j.ID] = j
	}
	var events []domain.ServiceVisit
	for _, r := range e.Reopened {
		job := jobs[r.Job]
		v := domain.ServiceVisit{Ref: fmt.Sprintf("Reopening %s v%d", r.Job.String(), r.Version),
			Order: job.Reference, Unit: job.Unit, Opened: r.At, ReturnOf: linked[r.Fix]}
		switch r.Kind {
		case domain.ReopenSameFault:
			v.Relation = domain.VisitSameFault
		case domain.ReopenPaperwork:
			v.Relation = domain.VisitPaperwork
		case domain.ReopenPlanned:
			v.Relation = domain.VisitPlanned
		case domain.ReopenUnexpected:
			v.Relation = domain.VisitUnclassified
		default:
			v.Relation = domain.VisitGap
		}
		events = append(events, v)
	}
	return events
}

// A callback label alone cannot establish the date of a return. Never turn
// one into a clean result because its corresponding visit is absent.
func (r *ComparedVisit) protectCallback() {
	callback := slices.IndexFunc(r.Fixes, func(f store.VisitFix) bool { return f.Outcome == domain.OutcomeCallback })
	if callback < 0 || r.Related90.State == domain.WindowReturn {
		return
	}
	for _, w := range []*domain.VisitWindow{&r.Any30, &r.Related30, &r.Related90} {
		if w.State == domain.WindowClear {
			w.State = domain.WindowUnresolved
			w.Ref = "Report " + r.Fixes[callback].ID.String()
		}
	}
}
