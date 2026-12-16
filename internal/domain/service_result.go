package domain

import (
	"regexp"
	"strings"
)

// ServiceResult is what the technician confirmed on this visit. An empty
// result is valid for previously saved reports and older offline clients.
type ServiceResult string

const (
	ServiceRestored   ServiceResult = "restored"
	ServiceUnverified ServiceResult = "unverified"
)

func (s ServiceResult) Label() string {
	switch s {
	case ServiceRestored:
		return "Repaired and checked"
	case ServiceUnverified:
		return "Unable to verify"
	default:
		return ""
	}
}

// Read only the evidence lines. Later notes can describe a different visit.
func serviceEvidence(notes *string) (reading, verification string) {
	if notes == nil {
		return "", ""
	}
	line, rest, _ := strings.Cut(*notes, "\n")
	if strings.HasPrefix(line, "Repair check (step ") && strings.Contains(line, "): ") &&
		strings.Contains(line, " before, ") && strings.HasSuffix(line, " after.") {
		reading = line
		line, _, _ = strings.Cut(rest, "\n")
	}
	if text, ok := strings.CutPrefix(line, "Verification: "); ok {
		verification = strings.Join(strings.Fields(text), " ")
	}
	return reading, verification
}

// Match complete negative statements, including a short explanation of why
// the check was impossible. "Could not test earlier" describes a different time.
const serviceSubject = `(?:service|repair|unit|system|operation|heating|cooling|it)`

var unableToCheck = regexp.MustCompile(
	`^(?:(?:i|we) )?(?:unable to|not able to|cannot|can not|could not|did not|can['’]t|couldn['’]t|didn['’]t) ` +
		`(?:test|verify|check)(?: (?:the )?` + serviceSubject + `)?$`,
)

var negativeServiceResult = regexp.MustCompile(
	`^(?:(?:the )?` + serviceSubject + ` )?` +
		`(?:(?:is |was )?(?:still )?not|(?:still )?(?:isn|wasn)['’]t|has(?: not|n['’]t) been) ` +
		`(?:tested|verified|checked|restored|working|heating|cooling)$`,
)

func placeholderCheck(text string) bool {
	switch strings.ToLower(strings.Trim(text, ". ")) {
	case "n/a", "n.a", "-", "–", "—":
		return true
	}
	return false
}

func noServiceCheck(text string) bool {
	for sentence := range strings.FieldsFuncSeq(text, func(r rune) bool { return strings.ContainsRune(".!?:;,()–—-", r) }) {
		statement, _, _ := strings.Cut(strings.ToLower(sentence), " because ")
		statement, _, _ = strings.Cut(statement, " due to ")
		statement = strings.TrimSpace(statement)
		switch statement {
		case "no test", "no test possible", "no test performed", "no test done",
			"test failed", "final test failed", "verification failed", "test did not pass", "test unsuccessful":
			return true
		}
		if unableToCheck.MatchString(statement) || negativeServiceResult.MatchString(statement) {
			return true
		}
	}
	return false
}

// A reading can document a check. It cannot decide whether service was
// restored or explain why a complete check was impossible.
func (s ServiceResult) Validate(notes *string) error {
	if s == "" {
		return nil
	}
	if s.Label() == "" {
		return invalidField("service_result", "Choose a service result for this visit.")
	}
	reading, verification := serviceEvidence(notes)
	placeholder := placeholderCheck(verification)
	if s == ServiceRestored && ((verification == "" && reading == "") || placeholder || noServiceCheck(verification)) {
		return invalidField("verification", "Enter the test result that confirmed service was working.")
	}
	if s == ServiceUnverified && (verification == "" || placeholder) {
		return invalidField("verification", "Explain why you could not verify service.")
	}
	return nil
}

// ForHandoff keeps an unsupported restoration claim from older records
// out of customer updates, service summaries and work order downloads.
// Preserve the recorded notes and original selection for corrections.
func (s ServiceResult) ForHandoff(notes *string) ServiceResult {
	if s == ServiceRestored && s.Validate(notes) != nil {
		return ""
	}
	return s
}

func (f FixInput) CustomerUpdate() string {
	text := "Work performed: " + f.Action
	switch f.ServiceResult.ForHandoff(f.Notes) {
	case ServiceRestored:
		return text + "\nService was working when we checked it during this visit."
	case ServiceUnverified:
		return text + "\nWe were unable to verify service during this visit."
	default:
		return text
	}
}

// A client editing the underlying work or its evidence must reconfirm the
// result. Older clients omit the field, so retire the old claim safely.
func (p FixPatch) ResultAfter(f FixInput) (ServiceResult, error) {
	result := f.ServiceResult
	if p.ServiceResult != nil {
		result = *p.ServiceResult
		if result == "" {
			return "", invalidField("service_result", "Choose a service result.")
		}
	} else if p.ChangesEvidence(f) {
		return "", nil
	}
	notes := f.Notes
	if p.Notes.Present {
		notes = p.Notes.Value
	}
	if result != f.ServiceResult && f.ServiceResult != "" {
		previous, oldCheck := serviceEvidence(f.Notes)
		current, check := serviceEvidence(notes)
		newReading := result == ServiceRestored && current != "" && current != previous
		if !newReading && (check == "" || strings.EqualFold(oldCheck, check)) {
			return "", invalidField("verification", "Record new evidence for the changed service result.")
		}
	}
	return result, result.Validate(notes)
}
