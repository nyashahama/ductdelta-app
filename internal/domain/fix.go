package domain

import (
	"fmt"
	"strconv"
	"strings"
	"unicode/utf8"
)

type FixRecord struct {
	ServiceResult ServiceResult
	Symptom       string
	FaultCodes    []string
	RootCause     string
	Action        string
	Notes         string
}

type Asset struct {
	ManufacturerText string
	ModelText        string
	Serial           string
}

type PartUsed struct {
	PartNumber  string
	Description string
	Quantity    float64
}

type RefrigerantEntry struct {
	Refrigerant string
	RecoveredLB float64
	ChargedLB   float64
}

// FormatFSMSummary produces a plain-text note for a field service system. The
// refrigerant ledger uses pounds across both tenant display unit systems.
func FormatFSMSummary(fix FixRecord, asset Asset, parts []PartUsed, refrigerant []RefrigerantEntry, _ UnitSystem) string {
	serial := singleLine(asset.Serial)
	if serial == "" {
		serial = "N/A"
	}
	unit := singleLine(asset.ManufacturerText + " " + asset.ModelText)
	lines := []string{"Unit: " + unit + " (S/N " + serial + ")", "Symptom: " + singleLine(fix.Symptom)}
	if len(fix.FaultCodes) != 0 {
		lines = append(lines, "Fault codes: "+singleLine(strings.Join(fix.FaultCodes, ", ")))
	}
	lines = append(lines, "Root cause: "+singleLine(fix.RootCause), "Action taken: "+singleLine(fix.Action))
	if result := fix.ServiceResult.ForHandoff(&fix.Notes).Label(); result != "" {
		lines = append(lines, "Service at visit: "+result)
	}

	if len(parts) != 0 {
		partNotes := make([]string, 0, len(parts))
		for _, part := range parts {
			name := singleLine(part.PartNumber)
			if description := singleLine(part.Description); description != "" {
				name += " (" + description + ")"
			}
			partNotes = append(partNotes, name+" x"+formatNumber(part.Quantity))
		}
		lines = append(lines, "Parts used: "+strings.Join(partNotes, "; "))
	}

	if len(refrigerant) != 0 {
		entries := make([]string, 0, len(refrigerant))
		for _, entry := range refrigerant {
			entries = append(entries, singleLine(entry.Refrigerant)+" recovered "+formatNumber(entry.RecoveredLB)+
				" lb / charged "+formatNumber(entry.ChargedLB)+" lb")
		}
		lines = append(lines, "Refrigerant: "+strings.Join(entries, "; "))
	}

	if notes := singleLine(fix.Notes); notes != "" {
		lines = append(lines, "Notes: "+notes)
	}
	summary := strings.Join(lines, "\n")
	const maxRunes = 1500
	if utf8.RuneCountInString(summary) > maxRunes {
		runes := []rune(summary)
		summary = string(runes[:maxRunes-1]) + "…"
	}
	return summary
}

func singleLine(text string) string {
	return strings.Join(strings.Fields(strings.ToValidUTF8(text, "�")), " ")
}

func formatNumber(value float64) string {
	return strconv.FormatFloat(value, 'f', -1, 64)
}

type Outcome string
type OutcomeSource string

const (
	OutcomePending  Outcome = "pending"
	OutcomeHeld     Outcome = "held"
	OutcomeCallback Outcome = "callback"
	OutcomeUnknown  Outcome = "unknown"

	OutcomeLabeller OutcomeSource = "labeller"
	OutcomeLead     OutcomeSource = "lead"
)

type FixOutcome struct {
	Outcome Outcome
	Source  OutcomeSource
}

func (o Outcome) isLabel() bool {
	return o == OutcomeHeld || o == OutcomeCallback || o == OutcomeUnknown
}

// Label applies an automatically determined outcome to a pending fix record.
func (f FixOutcome) Label(outcome Outcome) (FixOutcome, error) {
	if f.Outcome != OutcomePending || f.Source != "" || (outcome != OutcomeCallback && outcome != OutcomeUnknown) {
		return f, fmt.Errorf("%w: automatic labels require a pending fix and a callback or unknown result", ErrInvalidTransition)
	}
	return FixOutcome{Outcome: outcome, Source: OutcomeLabeller}, nil
}

// Override applies a lead's decision. The caller authorizes the lead and audits the change.
func (f FixOutcome) Override(outcome Outcome) (FixOutcome, error) {
	if (f.Outcome != OutcomePending && !f.Outcome.isLabel()) || !outcome.isLabel() {
		return f, fmt.Errorf("%w: lead override requires an outcome of held, callback, or unknown", ErrInvalidTransition)
	}
	return FixOutcome{Outcome: outcome, Source: OutcomeLead}, nil
}
