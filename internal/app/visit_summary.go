package app

import (
	"cmp"
	"slices"

	"github.com/nyashahama/ductdelta-app/internal/domain"
)

type VisitSummary struct {
	All                                               VisitGroup
	Groups                                            []VisitGroup
	Sessions, Abandoned, Requests, Charges, Unsettled int
	Micros                                            int64
	Minutes, MissingMinutes, Reviews                  int
	WithTiming, MedianSeconds                         int
	FollowUps                                         int
}

type VisitGroup struct {
	Family, Difficulty                                     string
	Calls, Guided, Attempted, Unguided, External, Unlinked int
	Any30, Related30, Related90                            ReturnCounts
}

type ReturnCounts struct {
	Recorded, Early, Clear, Pending, Gap, Unresolved, Open int
}

func (r VisitReport) Summary() VisitSummary {
	var s VisitSummary
	groups := make(map[[2]string]*VisitGroup)
	var durations []int64
	pending := map[domain.JobID]bool{}
	for _, v := range r.Rows {
		if !v.InScope {
			continue
		}
		s.All.add(v)
		key := [2]string{v.Family, v.Difficulty}
		if groups[key] == nil {
			groups[key] = &VisitGroup{Family: v.Family, Difficulty: v.Difficulty}
		}
		groups[key].add(v)
		if v.Job.FollowUp {
			pending[v.Job.ID] = true
		}
		s.Sessions += v.Sessions
		s.Abandoned += v.Abandoned
		s.Requests += v.Requests
		s.Charges += v.Calls
		s.Micros += v.Micros
		s.Unsettled += v.Unsettled
		s.Minutes += v.Minutes
		s.MissingMinutes += v.MissingMinutes
		s.Reviews += v.Reviews
		if v.CauseSeconds != nil {
			durations = append(durations, *v.CauseSeconds)
		}
	}
	for _, g := range groups {
		s.Groups = append(s.Groups, *g)
	}
	slices.SortFunc(s.Groups, func(a, b VisitGroup) int {
		return cmp.Or(cmp.Compare(a.Family, b.Family), cmp.Compare(a.Difficulty, b.Difficulty))
	})
	s.FollowUps = len(pending)
	s.WithTiming = len(durations)
	if n := len(durations); n > 0 {
		slices.Sort(durations)
		s.MedianSeconds = int((durations[(n-1)/2] + durations[n/2]) / 2)
	}
	return s
}

func (g *VisitGroup) add(v ComparedVisit) {
	g.Calls++
	switch v.Use {
	case "guided":
		g.Guided++
	case "attempted":
		g.Attempted++
	case "no_guidance":
		g.Unguided++
	case "external_only":
		g.External++
	case "unlinked":
		g.Unlinked++
	}
	g.Any30.add(v.Any30)
	g.Related30.add(v.Related30)
	g.Related90.add(v.Related90)
}

func (c *ReturnCounts) add(w domain.VisitWindow) {
	switch w.State {
	case domain.WindowOpen:
		c.Open++
	case domain.WindowReturn:
		c.Recorded++
		if !w.Mature {
			c.Early++
		}
	case domain.WindowClear:
		c.Clear++
	case domain.WindowPending:
		c.Pending++
	case domain.WindowUnresolved:
		c.Unresolved++
	case domain.WindowGap:
		c.Gap++
	}
}
