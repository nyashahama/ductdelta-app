package domain

import "time"

type VisitRelation string

const (
	VisitUnclassified VisitRelation = "unknown"
	VisitPaperwork    VisitRelation = "paperwork"
	VisitPlanned      VisitRelation = "planned"
	VisitSameFault    VisitRelation = "same_fault"
	VisitUnrelated    VisitRelation = "unrelated"
	// A job without a matching visit or an unclassified reopening is a gap
	// in evidence, not proof that a technician went to site.
	VisitGap VisitRelation = "gap"
)

// ServiceVisit separates the identity of a visit from the order and the unit.
// ReturnOf, when present, identifies the previous visit the office has checked.
type ServiceVisit struct {
	Ref, Order, Unit string
	Opened, Closed   time.Time
	ReturnOf         string
	Relation         VisitRelation
}

type WindowState string

const (
	WindowOpen       WindowState = "visit_open"
	WindowGap        WindowState = "history_incomplete"
	WindowPending    WindowState = "awaiting_follow_up"
	WindowUnresolved WindowState = "relation_unknown"
	WindowReturn     WindowState = "return_recorded"
	WindowClear      WindowState = "none_recorded"
)

// Ref points to the first event supporting the result. Mature is independent
// of evidence: a confirmed failure may be visible long before the window ends.
type VisitWindow struct {
	State  WindowState
	Ref    string
	Mature bool
}

type VisitObservation struct {
	Any30, Related30, Related90 VisitWindow
}

type VisitHistory struct {
	// Through is the observation cutoff in company local time, exclusive.
	Through  time.Time
	Complete bool
	Visits   []ServiceVisit
}

func (h VisitHistory) Observe(visit ServiceVisit) VisitObservation {
	any30, related30 := h.window(visit, 30)
	_, related90 := h.window(visit, 90)
	return VisitObservation{Any30: any30, Related30: related30, Related90: related90}
}

func (h VisitHistory) window(visit ServiceVisit, days int) (VisitWindow, VisitWindow) {
	if visit.Closed.IsZero() || !visit.Closed.Before(h.Through) {
		open := VisitWindow{State: WindowOpen}
		return open, open
	}
	zone := h.Through.Location()
	y, m, d := visit.Closed.In(zone).Date()
	end := time.Date(y, m, d+days+1, 0, 0, 0, 0, zone)
	anyReturn := VisitWindow{Mature: !end.After(h.Through), State: WindowClear}
	if !h.Complete || visit.Unit == "" {
		anyReturn.State = WindowGap
	} else if !anyReturn.Mature {
		anyReturn.State = WindowPending
	}
	related := anyReturn
	if visit.Unit == "" {
		return anyReturn, related
	}
	var anyAt, relatedAt time.Time
	for _, later := range h.Visits {
		if later.Ref == visit.Ref || later.Relation == VisitPaperwork || later.Unit != "" && later.Unit != visit.Unit ||
			!later.Opened.After(visit.Closed) || !later.Opened.Before(end) || !later.Opened.Before(h.Through) {
			continue
		}
		if later.Unit == "" || later.Relation == VisitGap {
			anyReturn.record(WindowGap, later, &anyAt)
			related.record(WindowGap, later, &relatedAt)
			continue
		}
		anyReturn.record(WindowReturn, later, &anyAt)
		switch {
		case later.ReturnOf != visit.Ref:
			related.record(WindowUnresolved, later, &relatedAt)
		case later.Relation == VisitSameFault:
			related.record(WindowReturn, later, &relatedAt)
		case later.Relation != VisitUnrelated && later.Relation != VisitPlanned:
			related.record(WindowUnresolved, later, &relatedAt)
		}
	}
	return anyReturn, related
}

func (w *VisitWindow) record(state WindowState, event ServiceVisit, at *time.Time) {
	rank := func(s WindowState) int {
		switch s {
		case WindowReturn:
			return 3
		case WindowGap:
			return 2
		case WindowUnresolved:
			return 1
		default:
			return 0
		}
	}
	current, next := rank(w.State), rank(state)
	if next < current || (next == current && !at.IsZero() && !event.Opened.Before(*at)) {
		return
	}
	w.State, w.Ref, *at = state, event.Ref, event.Opened
}
