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

// A reading can document a check. It cannot decide whether service was
// restored or explain why a complete check was impossible.
func (s ServiceResult) Validate(notes *string) error {
	if s == "" {
		return nil
	}
	if s.Label() == "" {
		return invalidField("service_result", "Choose a service result for this visit.")
	}
	text := ""
	if notes != nil {
		text = *notes
	}
	line, rest, _ := strings.Cut(text, "\n")
	if strings.HasPrefix(line, "Repair check (step ") && strings.Contains(line, "): ") &&
		strings.Contains(line, " before, ") && strings.HasSuffix(line, " after.") {
		if s == ServiceRestored {
			return nil
		}
		line, _, _ = strings.Cut(rest, "\n")
	}
	if v, ok := strings.CutPrefix(line, "Verification: "); !ok || strings.TrimSpace(v) == "" {
		return invalidField("verification", "Record the test result or explain why you could not verify service.")
	}
	return nil
}

func (f FixInput) CustomerUpdate() string {
	text := "Work performed: " + f.Action
	switch f.ServiceResult {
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
	return result, result.Validate(notes)
}
