package app

import (
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/nyashahama/ductdelta-app/internal/domain"
)

const visitsHeader = "visit_ref,external_ref,asset_external_ref,opened_at,closed_at,family,difficulty,eligible,return_of,relation\n"
const sampleVisit = "V-1,A,U,2026-02-02T08:00:00Z,2026-02-02T10:00:00Z,Fan,routine,yes,,unknown\n"
const sampleRepeat = "V-2,A,U,2026-02-03T15:00:00+02:00,,Fan,complex,no,V-1,same_fault\n"

func TestReadComparisonVisits(t *testing.T) {
	// Accept reversed visit order, a UTF-8 BOM, embedded commas, missing
	// unit information and an open service call from outside DuctDelta.
	data := "\ufeff" + visitsHeader + sampleRepeat + sampleVisit +
		"V-3,,,2026-02-03T12:00:00Z,,\"Indoor, split\",unknown,yes,,unknown\n"
	rows, err := readVisits([]byte(data))
	if err != nil || len(rows) != 3 || rows[0].ServiceVisit.ReturnOf != "V-1" || rows[0].Eligible || !rows[2].Eligible || rows[2].Family != "Indoor, split" || !rows[2].Closed.IsZero() {
		t.Fatalf("parsed visits %+v, %v", rows, err)
	}
	var header strings.Builder
	if err := WriteVisitTemplate(&header); err != nil || header.String() != visitsHeader {
		t.Fatalf("incompatible template: %q %v", header.String(), err)
	}
}

func TestComparisonNeverDropsRowsSilently(t *testing.T) {
	replace := func(old, newText string) string {
		return visitsHeader + sampleVisit + strings.Replace(sampleRepeat, old, newText, 1)
	}
	for name, data := range map[string]string{
		"wrong columns":     strings.Replace(visitsHeader+sampleVisit, "external_ref", "notes", 1),
		"duplicate":         visitsHeader + sampleVisit + sampleVisit,
		"bad csv":           visitsHeader + sampleVisit + "\"V\n",
		"unresolved parent": replace("V-1", "missing"),
		"self":              replace("V-1", "V-2"),
		"wrong unit":        replace(",U,", ",OTHER,"),
		"time travel":       replace("02-03", "02-01"),
		"no offset":         replace("+02:00", ""),
		"private free text": replace("same_fault", "some notes"),
		"no eligibility":    replace(",no,", ",,"),
		"no origin":         replace(",V-1,", ",,"),
		"bad close":         strings.Replace(visitsHeader+sampleVisit, "T10:", "T07:", 1),
		"paperwork":         strings.Replace(visitsHeader+sampleVisit, "unknown", "paperwork", 1),
		"control":           replace("V-2", "V-\x002"),
		"empty":             visitsHeader,
		"oversize":          visitsHeader + strings.Repeat("a", MaxVisitFileBytes),
	} {
		t.Run(name, func(t *testing.T) {
			rows, err := readVisits([]byte(data))
			if len(rows) != 0 || !errors.Is(err, domain.ErrValidation) {
				t.Fatalf("partial result %v or bad error %v", rows, err)
			}
		})
	}
}

func TestComparisonCutoffUsesCompanyLocalDays(t *testing.T) {
	zone := time.FixedZone("local", 2*60*60)
	now := time.Date(2026, 4, 1, 2, 0, 0, 0, zone)
	input := domain.VisitRange{From: "2026-02-01", Through: "2026-02-28", HistoryThrough: "2026-03-31"}
	start, end, until, err := input.Limits(now)
	if err != nil || start.UTC().Format(time.RFC3339) != "2026-01-31T22:00:00Z" || end.Day() != 1 || end.Month() != time.March || !until.Equal(now.Add(-2*time.Hour)) {
		t.Fatalf("bounds %v %v %v %v", start, end, until, err)
	}
	input.HistoryThrough = "2026-04-01"
	if _, _, until, err = input.Limits(now); err != nil || !until.Equal(now) {
		t.Fatalf("today must be partial: %v %v", until, err)
	}
	for _, day := range []string{"invalid", "2026-02-26", "2026-04-02", "2026-02-29"} {
		input.HistoryThrough = day
		if _, _, _, err = input.Limits(now); !errors.Is(err, domain.ErrValidation) {
			t.Fatalf("accepted cutoff %q: %v", day, err)
		}
	}
}
