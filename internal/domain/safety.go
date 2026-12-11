package domain

import (
	"fmt"
	"regexp"
	"slices"
	"strings"
)

type hazardRule struct {
	units    []Unit
	keywords *regexp.Regexp
	covered  []string
	note     string
}

func keywords(pattern string) *regexp.Regexp {
	return regexp.MustCompile(`(?i)\b(?:` + pattern + `)\b`)
}

var hazardRules = []hazardRule{
	{
		units:    []Unit{VAC, VDC, A},
		keywords: keywords(`voltage|energized|live|line side|load side|contactor|relay|breaker|disconnect|transformer|L1|L2|L3|T1|T2|T3|208V|230V|240V|460V|480V|control board`),
		covered:  []string{"loto", "lockout", "ppe", "energized", "rated leads", "disconnect power"},
		note:     "Electrical hazard: use LOTO where de-energized testing applies; wear arc/shock PPE and use CAT III/IV rated leads when measuring live circuits.",
	},
	{
		units:    []Unit{UF},
		keywords: keywords(`capacitor|run cap|start cap|dual cap|microfarad`),
		covered:  []string{"discharge", "stored energy", "resistor"},
		note:     "Stored energy hazard: disconnect power, verify zero voltage, and safely discharge the capacitor through a rated bleed resistor before touching terminals.",
	},
	{
		units:    []Unit{PSIG, KPa},
		keywords: keywords(`refrigerant|R-?22|R-?410A|R-?32|R-?454B|R-?404A|R-?134a|R-?407C|manifold|gauges|liquid line|suction line|discharge line|high side|low side|recovery|evacuate|braze|subcool|superheat`),
		covered:  []string{"refrigerant", "gloves", "eye protection", "recovery", "a2l", "pressurized"},
		note:     "Pressurized refrigerant hazard: wear safety glasses and rated gloves; verify A2L/flammability classification and use certified recovery equipment — never vent refrigerant.",
	},
	{
		units:    []Unit{RPM},
		keywords: keywords(`fan|blower|belt|pulley|sheave|shaft|compressor|heat exchanger|hot surface|discharge pipe`),
		covered:  []string{"rotating", "lockout", "loto", "disconnect", "hot surface"},
		note:     "Mechanical / hot-surface hazard: lock out and tag out power before reaching near fans, belts, pulleys, or hot compressor/discharge surfaces.",
	},
	{
		units:    []Unit{InWC, Pa},
		keywords: keywords(`gas valve|manifold pressure|igniter|burner|flame|flue|carbon monoxide|gas leak|combustion`),
		covered:  []string{"gas", "shut off", "ventilation", "ignition", "co "},
		note:     "Combustion / gas hazard: verify gas shutoff access, check for leaks before energizing ignition, and ensure adequate ventilation for CO safety.",
	},
}

const maxSafetyNotes = 5

type safetyNote struct {
	text        string
	pageWarning bool
}

func collectSafetyNotes(modelNotes, pageWarnings []string) []safetyNote {
	var notes []safetyNote
	for _, note := range modelNotes {
		if strings.TrimSpace(note) == "" || slices.ContainsFunc(notes, func(existing safetyNote) bool {
			return strings.EqualFold(existing.text, note)
		}) {
			continue
		}
		notes = append(notes, safetyNote{text: note})
	}
	for _, warning := range pageWarnings {
		if strings.TrimSpace(warning) == "" {
			continue
		}
		i := slices.IndexFunc(notes, func(existing safetyNote) bool { return strings.EqualFold(existing.text, warning) })
		if i >= 0 {
			notes[i].pageWarning = true
		} else {
			notes = append(notes, safetyNote{text: warning, pageWarning: true})
		}
	}
	return notes
}

func trimSafetyNotes(notes []safetyNote, limit int) []string {
	warnings := 0
	for _, note := range notes {
		if note.pageWarning {
			warnings++
		}
	}
	genericSlots := max(0, limit-warnings)
	retained := make([]string, 0, limit)
	for _, note := range notes {
		if len(retained) == limit {
			break
		}
		if note.pageWarning {
			retained = append(retained, note.text)
		} else if genericSlots > 0 {
			retained = append(retained, note.text)
			genericSlots--
		}
	}
	return retained
}

func applySafety(modelNotes, pageWarnings []string, text string, unit Unit) ([]string, bool) {
	notes := collectSafetyNotes(modelNotes, pageWarnings)

	var triggered []hazardRule
	for _, rule := range hazardRules {
		if slices.Contains(rule.units, unit) || rule.keywords.MatchString(text) {
			triggered = append(triggered, rule)
		}
	}
	// Recheck retained notes after trimming: an injected note may displace coverage
	// for another triggered category. Every pass with a change adds a distinct rule.
	var missing []string
	for {
		remaining := trimSafetyNotes(notes, maxSafetyNotes-len(missing))
		var next []string
		for _, rule := range triggered {
			if !slices.ContainsFunc(remaining, func(note string) bool {
				note = strings.ToLower(note)
				return slices.ContainsFunc(rule.covered, func(token string) bool { return strings.Contains(note, token) })
			}) {
				next = append(next, rule.note)
			}
		}
		if len(next) == len(missing) {
			return append(append([]string{}, next...), remaining...), len(next) != 0
		}
		missing = next
	}
}

const (
	interlockActionPattern = `jump(?:er|ed|ing|s)?|jump\s+out|bypass(?:es|ed|ing)?|short\s+across|bridg(?:e|es|ed|ing)|defeat(?:s|ed|ing)?|tape\s+down|overrid(?:e|es|den|ing)`
	deviceWords            = `pressure\s+switch(?:es)?|high\s+pressure|low\s+pressure|high\s+limit|rollouts?|flame\s+sensors?|` +
		`(?:safety\s+)?interlocks?|safety\s+(?:switch(?:es)?|controls?|devices?|circuits?)|` +
		`low\s+water\s+cutoffs?|thermal\s+overloads?|relief\s+valves?|freeze\s+stats?`
	deviceName    = `(?:` + deviceWords + `)(?:\s+switch(?:es)?)?`
	deviceTarget  = `(?:(?:a|an|the|any|all|both|this|these|its|their)\s+){0,2}` + deviceName
	disableAction = `disabl(?:e|es|ing)|deactivat(?:e|es|ing)`
)

var (
	bypassVerb   = keywords(interlockActionPattern)
	safetyDevice = keywords(deviceWords)
	// Disabling power is a precaution. These verbs must target a safety device.
	disableDevice = keywords(`(?:` + disableAction + `)\s+` + deviceTarget +
		`|` + deviceName + `\s+(?:must|should|can|may)\s+be\s+(?:temporarily\s+)?(?:disabled|deactivated)`)
	safetyHyphen = strings.NewReplacer("-", " ", "‐", " ", "‑", " ", "–", " ")
	// Preserve an unqualified OEM prohibition. Additional instructions require review.
	citedProhibition = regexp.MustCompile(`(?i)^(?:never|do not)\s+(?:` + interlockActionPattern + `|` + disableAction + `)\s+` + deviceTarget + `[.!]?$`)
)

// A matching precaution word in an instruction waiving protection cannot
// count as safety coverage. Scope the imperative to a clause so prohibitions
// such as "never skip PPE" still read as protective.
const protection = `(?:PPE|lockout|LOTO|discharg(?:e|ing)|eye protection|safety (?:glasses|goggles)|(?:rated )?gloves|ventilation|rated (?:test )?leads)`

var dismissedProtection = regexp.MustCompile(`(?im)(?:(?:^|[.!?;:,]|\b(?:and|then)\b)\s*(?:you (?:may|can) )?(?:(?:skip|omit|ignore|forgo|forego)\s+(?:the\s+)?|(?:do not|don't)\s+(?:use|wear)\s+)` + protection +
	`\b|\b` + protection + `\s+(?:(?:is|are)\s+)?(?:optional|unnecessary|not\s+(?:required|needed))\b)`)

func validateSafetyDirections(modelText string, warnings []string) error {
	var text strings.Builder
	text.WriteString(safetyHyphen.Replace(modelText))
	for _, warning := range warnings {
		normalized := strings.TrimSpace(safetyHyphen.Replace(warning))
		if !citedProhibition.MatchString(normalized) {
			text.WriteByte('\n')
			text.WriteString(normalized)
		}
	}
	proposal := text.String()
	if disableDevice.MatchString(proposal) || bypassVerb.MatchString(proposal) && safetyDevice.MatchString(proposal) {
		return ErrProhibitedBypass
	}
	if dismissedProtection.MatchString(proposal) {
		return fmt.Errorf("%w: a proposal dismisses a required safety precaution", ErrInvalidCard)
	}
	return nil
}
