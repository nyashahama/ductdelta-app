package jobs

import (
	"testing"
	"time"
)

func TestRetentionSchedulesUseUTC(t *testing.T) {
	start := time.Date(2026, 12, 6, 5, 25, 0, 0, time.FixedZone("local", 2*3600))
	tests := []struct {
		s    calendarSchedule
		want string
	}{{calendarSchedule{-1, 15, -1}, "2026-12-06T04:15:00Z"}, {calendarSchedule{3, 30, -1}, "2026-12-06T03:30:00Z"}, {calendarSchedule{4, 30, 0}, "2026-12-06T04:30:00Z"}}
	for _, tc := range tests {
		next := tc.s.Next(start)
		if next.Format(time.RFC3339) != tc.want || !tc.s.Next(next).After(next) {
			t.Fatalf("after %v got %v, expected %s", start, next, tc.want)
		}
	}
}
