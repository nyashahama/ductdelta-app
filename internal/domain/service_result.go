package domain

import "strings"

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

// Catch explicit no-check statements from older drafts. Never infer a
// positive result from free text, or match words inside a longer statement.
func noServiceCheck(text string) bool {
	for statement := range strings.FieldsFuncSeq(text, func(r rune) bool { return strings.ContainsRune(".!?:;", r) }) {
		switch strings.ToLower(strings.TrimSpace(statement)) {
		case "not tested", "not verified", "unable to test", "unable to verify", "could not test", "could not verify",
			"no test possible", "no test performed", "no test done", "service not restored", "still not working":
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
	if s == ServiceRestored && ((verification == "" && reading == "") || noServiceCheck(verification)) {
		return invalidField("verification", "Enter the test result that confirmed service was working.")
	}
	if s == ServiceUnverified && verification == "" {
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
