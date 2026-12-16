package domain

import (
	"testing"
	"time"
)

func TestVisitWindowsTrackReturnsAndCoverageSeparately(t *testing.T) {
	at := func(day int) time.Time { return time.Date(2026, 1, 1+day, 16, 0, 0, 0, time.UTC) }
	first := ServiceVisit{Ref: "first", Order: "A", Unit: "U", Opened: at(-1), Closed: at(0)}
	later := func(day int, relation VisitRelation) ServiceVisit {
		return ServiceVisit{Ref: "second", Order: "B", Unit: first.Unit, Opened: at(day), Relation: relation, ReturnOf: first.Ref}
	}
	unknown := later(8, "unknown")
	unknown.ReturnOf = ""
	unlinked := unknown
	unlinked.Unit = ""
	different := unknown
	different.Unit = "Other"
	sameOrder := later(1, "same_fault")
	sameOrder.Order = "A"
	multi := later(60, "same_fault")
	multi.Ref = "third"
	for _, tt := range []struct {
		name                        string
		through                     int
		complete                    bool
		events                      []ServiceVisit
		any30, related30, related90 WindowState
	}{
		{"no evidence", 135, false, nil, WindowGap, WindowGap, WindowGap},
		{"not enough follow-up", 12, true, nil, WindowPending, WindowPending, WindowPending},
		{"first window only", 42, true, nil, WindowClear, WindowClear, WindowPending},
		{"different unit", 92, true, []ServiceVisit{different}, WindowClear, WindowClear, WindowClear},
		{"unknown unit", 92, true, []ServiceVisit{unlinked}, WindowGap, WindowGap, WindowGap},
		{"unknown relation", 92, true, []ServiceVisit{unknown}, WindowReturn, WindowUnresolved, WindowUnresolved},
		{"paperwork", 92, true, []ServiceVisit{later(5, "paperwork")}, WindowClear, WindowClear, WindowClear},
		{"planned", 92, true, []ServiceVisit{later(3, "planned")}, WindowReturn, WindowClear, WindowClear},
		{"unrelated", 92, true, []ServiceVisit{later(29, "unrelated")}, WindowReturn, WindowClear, WindowClear},
		{"same order", 10, false, []ServiceVisit{sameOrder}, WindowReturn, WindowReturn, WindowReturn},
		{"related after another visit", 94, true, []ServiceVisit{later(1, "planned"), multi}, WindowReturn, WindowClear, WindowReturn},
		{"related after an unlinked visit", 94, true, []ServiceVisit{unlinked, multi}, WindowGap, WindowGap, WindowReturn},
		{"last day 30", 31, true, []ServiceVisit{later(30, "same_fault")}, WindowReturn, WindowReturn, WindowReturn},
		{"last day 90", 91, true, []ServiceVisit{later(90, "same_fault")}, WindowClear, WindowClear, WindowReturn},
		{"late visit", 93, true, []ServiceVisit{later(91, "same_fault")}, WindowClear, WindowClear, WindowClear},
		{"future event", 43, true, []ServiceVisit{later(55, "same_fault")}, WindowClear, WindowClear, WindowPending},
	} {
		t.Run(tt.name, func(t *testing.T) {
			result := (VisitHistory{Complete: tt.complete, Through: at(tt.through), Visits: tt.events}).Observe(first)
			if result.Any30.State != tt.any30 || result.Related30.State != tt.related30 || result.Related90.State != tt.related90 {
				t.Fatalf("got %+v", result)
			}
			if tt.related90 == WindowReturn && result.Related90.Ref == "" {
				t.Fatal("lost the related visit reference")
			}
		})
	}
}

func TestVisitWindowsUseFullLocalDatesAndMatchingRepairs(t *testing.T) {
	zone, err := time.LoadLocation("America/New_York")
	if err != nil {
		t.Fatal(err)
	}
	at := func(day, hour int) time.Time { return time.Date(2026, 3, day, hour, 0, 0, 0, zone) }
	first := ServiceVisit{Ref: "a", Order: "A", Unit: "unit", Opened: at(1, 0), Closed: at(1, 1)}
	h := VisitHistory{Through: at(31, 22), Complete: true}
	if got := h.Observe(first).Any30.State; got != WindowPending {
		t.Fatalf("partial final day: %v", got)
	}
	h.Through = at(32, 0)
	if got := h.Observe(first).Any30.State; got != WindowClear {
		t.Fatalf("DST: %v", got)
	}
	h.Visits = []ServiceVisit{{Ref: "b", Unit: first.Unit, Opened: at(31, 23).UTC(), Relation: "same_fault", ReturnOf: "different"}}
	if got := h.Observe(first); got.Any30.State != WindowReturn || got.Related30.State != WindowUnresolved {
		t.Fatalf("related to a different visit: %+v", got)
	}
	h.Visits[0].ReturnOf = "a"
	h.Visits[0].Opened = first.Closed.Add(time.Minute)
	if got := h.Observe(first).Related30.State; got != WindowReturn {
		t.Fatalf("same-day return: %v", got)
	}
	h.Visits[0].Opened = first.Closed
	if got := h.Observe(first).Any30.State; got == WindowReturn {
		t.Fatal("overlapping visits are not later visits")
	}
	first.Unit = ""
	if got := h.Observe(first).Any30.State; got != WindowGap {
		t.Fatalf("missing original unit: %v", got)
	}
	first.Closed = time.Time{}
	if got := h.Observe(first).Any30.State; got != WindowOpen {
		t.Fatalf("open visit: %v", got)
	}
}

func TestUnmatchedJobsBlockClaimsWithoutInventingSiteActivity(t *testing.T) {
	day := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	first := ServiceVisit{Ref: "start", Unit: "A", Closed: day}
	h := VisitHistory{Complete: true, Through: day.AddDate(0, 0, 100), Visits: []ServiceVisit{
		{Ref: "possibly missed", Unit: "A", Opened: day.AddDate(0, 0, 35), Relation: VisitGap},
	}}
	got := h.Observe(first)
	if got.Any30.State != WindowClear || got.Related90.State != WindowGap || got.Related90.Ref != "possibly missed" || !got.Related90.Mature {
		t.Fatalf("gap on day 35: %+v", got)
	}
	h.Visits = append(h.Visits, ServiceVisit{Ref: "confirmed", Unit: "A", Opened: day.AddDate(0, 0, 18), ReturnOf: first.Ref, Relation: VisitSameFault})
	h.Through = day.AddDate(0, 0, 19)
	got = h.Observe(first)
	if got.Related30.Mature || got.Related30.State != WindowReturn || got.Related90.Ref != "confirmed" {
		t.Fatalf("known early callback: %+v", got)
	}
}
