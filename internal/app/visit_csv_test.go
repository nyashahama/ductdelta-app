package app

import (
	"encoding/csv"
	"errors"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/nyashahama/ductdelta-app/internal/domain"
)

const visitsHeader = "visit_ref,external_ref,asset_external_ref,opened_at,closed_at,family,difficulty,eligible,return_of,relation\n"
const sampleVisit = "V-1,A,U,2026-02-02T08:00:00Z,2026-02-02T10:00:00Z,Fan,routine,yes,,unknown\n"
const sampleRepeat = "V-2,A,U,2026-02-03T15:00:00+02:00,,Fan,complex,no,V-1,same_fault\n"

func TestVisitExportDistinguishesBothOccurrencesOfTheSameHour(t *testing.T) {
	zone, err := time.LoadLocation("America/New_York")
	if err != nil {
		t.Fatal(err)
	}
	visits, err := readVisits([]byte(visitsHeader +
		"V-1,W,U,2026-11-01T05:30:00.542Z,2026-11-01T06:30:00.542Z,Fan,routine,yes,,unknown\n"))
	if err != nil {
		t.Fatal(err)
	}
	report := VisitReport{
		Now: time.Date(2026, 11, 2, 12, 0, 0, 0, zone), Until: time.Date(2026, 11, 2, 5, 0, 0, 0, time.UTC),
		Rows: []ComparedVisit{{visitRow: visits[0]}},
	}
	var buf strings.Builder
	if err := report.WriteCSV(&buf); err != nil {
		t.Fatal(err)
	}
	rows, err := csv.NewReader(strings.NewReader(buf.String())).ReadAll()
	if err != nil || len(rows) != 2 {
		t.Fatalf("visit CSV: %v, %v", rows, err)
	}
	for name, want := range map[string]string{
		"opened_at": "2026-11-01T01:30:00.542-04:00", "closed_at": "2026-11-01T01:30:00.542-05:00",
		"history_cutoff_exclusive": "2026-11-02T00:00:00-05:00", "generated_at": "2026-11-02T12:00:00-05:00",
	} {
		if i := slices.Index(rows[0], name); i < 0 || rows[1][i] != want {
			t.Errorf("%s should be %s in company time, got row %q", name, want, rows[1])
		}
	}
}

func TestHistoricalCSVTimePreservesTheInstant(t *testing.T) {
	zone, err := time.LoadLocation("Africa/Monrovia")
	if err != nil {
		t.Fatal(err)
	}
	// The local offset in 1970 had 30 seconds beyond the whole minutes.
	original := time.Unix(0, 542000000)
	stamp := csvDate(&original, zone)
	got, err := time.Parse(time.RFC3339Nano, stamp)
	if err != nil || !got.Equal(original) {
		t.Fatalf("CSV timestamp %q changed %v: %v", stamp, original, err)
	}
}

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
