package domain

import "time"

type VisitRange struct {
	From, Through, HistoryThrough string
	Complete                      bool
	Expected                      int
}

// Limits returns exclusive ends. Today is observable only up to the current instant.
func (r VisitRange) Limits(now time.Time) (start, end, until time.Time, err error) {
	day := func(value string) time.Time {
		d, e := time.ParseInLocation(time.DateOnly, value, now.Location())
		if e != nil || d.Year() < 1 || d.After(now) {
			err = invalidField("visits", "Use valid company dates no later than today.")
		}
		return d
	}
	start = day(r.From)
	end = day(r.Through).AddDate(0, 0, 1)
	until = day(r.HistoryThrough).AddDate(0, 0, 1)
	if err == nil && (!start.Before(end) || end.After(until)) {
		err = invalidField("visits", "History must cover the full comparison period. Check the start and end dates.")
	}
	if until.After(now) {
		until = now
	}
	return
}
