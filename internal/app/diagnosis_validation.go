package app

import (
	"bytes"
	"encoding/json"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/store"
)

func validateStart(req *store.StartSession) error {
	req.Symptom = strings.TrimSpace(req.Symptom)
	if req.Source == "" {
		req.Source = "typed"
	}
	fields := validateField(nil, "id", "Expected UUIDv7.", validV7(req.ID))
	fields = validateField(fields, "job_id", "Expected UUIDv7.", validV7(req.JobID))
	fields = validateField(fields, "symptom_event_id", "Expected UUIDv7.", req.SymptomEventID.IsZero() || validV7(req.SymptomEventID))
	fields = validateField(fields, "symptom", "Enter a symptom between 1 and 4000 characters.", eventText(req.Symptom, 1, 4000))
	fields = validateField(fields, "source", "Expected typed or voice.", req.Source == "typed" || req.Source == "voice")
	fields = validateField(fields, "photo_keys", "Maximum 10 photo keys.", len(req.PhotoKeys) <= 10)
	return validate(fields)
}

func validV7[T ~[16]byte](id T) bool { return id[6]>>4 == 7 && id[8]>>6 == 2 }

func eventText(s string, minRunes, maxRunes int) bool {
	length := utf8.RuneCountInString(strings.TrimSpace(s))
	return utf8.ValidString(s) && !strings.ContainsRune(s, 0) && length >= minRunes && utf8.RuneCountInString(s) <= maxRunes
}

func eventPayload[T any](data json.RawMessage) (T, error) {
	var result T
	var version domain.PayloadVersion
	if !json.Valid(data) || json.Unmarshal(data, &version) != nil || version.V != 1 {
		return result, validate(validateField(nil, "payload.v", "Expected a version 1 payload.", false))
	}
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&result); err != nil {
		return result, validate(validateField(nil, "payload", "Invalid event payload.", false))
	}
	return result, nil
}

func validateTechEvent(event domain.Event) error {
	if !validV7(event.ID) {
		return validate(validateField(nil, "id", "Expected UUIDv7.", false))
	}
	return validateTechPayload(event.Kind, event.Payload)
}

func validateTechPayload(kind domain.EventKind, data json.RawMessage) error {
	valid := false
	switch kind {
	case domain.EventReading:
		p, err := eventPayload[domain.ReadingPayload](data)
		if err != nil {
			return err
		}
		if p.ForCardSeq > 0 {
			return domain.ValidateReading(p.Quantity, p.ConfirmedOutOfRange)
		}
	case domain.EventAnswer:
		p, err := eventPayload[domain.AnswerPayload](data)
		if err != nil {
			return err
		}
		valid = p.ForCardSeq > 0 && eventText(p.Choice, 0, 200) && eventText(p.Text, 0, 4000) &&
			(strings.TrimSpace(p.Choice) != "" || strings.TrimSpace(p.Text) != "")
	case domain.EventSkip:
		p, err := eventPayload[domain.SkipPayload](data)
		if err != nil {
			return err
		}
		valid = p.ForCardSeq > 0 && slices.Contains([]string{"unsafe", "no_access", "no_tool", "not_applicable", "other"}, p.Reason) &&
			eventText(p.Note, 0, 1000)
	case domain.EventPhoto:
		p, err := eventPayload[domain.PhotoPayload](data)
		if err != nil {
			return err
		}
		valid = p.ForCardSeq >= 0 && eventText(string(p.Key), 1, 300) && eventText(p.Caption, 0, 500)
	case domain.EventAudio:
		p, err := eventPayload[domain.AudioPayload](data)
		if err != nil {
			return err
		}
		valid = p.ForCardSeq >= 0 && eventText(string(p.Key), 1, 300) && p.DurationMS > 0 && p.DurationMS <= 120000
	case domain.EventCorrection:
		p, err := eventPayload[domain.CorrectionInput](data)
		if err != nil {
			return err
		}
		bySeq := p.CorrectsSeq != nil && *p.CorrectsSeq > 0 && p.CorrectsEventID == nil
		byID := p.CorrectsEventID != nil && validV7(*p.CorrectsEventID) && p.CorrectsSeq == nil
		if (bySeq || byID) && (p.ExpectedResultID == nil || validV7(*p.ExpectedResultID)) {
			var fields map[string]json.RawMessage
			if err := json.Unmarshal(p.Replacement, &fields); err != nil {
				break
			}
			if _, hasQuantity := fields["quantity"]; hasQuantity {
				return validateTechPayload(domain.EventReading, p.Replacement)
			}
			return validateTechPayload(domain.EventAnswer, p.Replacement)
		}
	case domain.EventFeedback:
		p, err := eventPayload[domain.FeedbackPayload](data)
		if err != nil {
			return err
		}
		valid = p.ForCardSeq > 0 && slices.Contains([]string{"wrong_unit_type", "already_checked", "unsafe_suggestion", "inaccurate_citation", "other"}, p.Reason) &&
			eventText(p.Note, 0, 1000)
	case domain.EventNote:
		p, err := eventPayload[domain.NotePayload](data)
		if err != nil {
			return err
		}
		valid = eventText(p.Text, 1, 4000)
	case domain.EventResumed:
		_, err := eventPayload[domain.PayloadVersion](data)
		return err
	case domain.EventAbandoned:
		p, err := eventPayload[domain.AbandonedPayload](data)
		if err != nil {
			return err
		}
		valid = slices.Contains([]string{"fixed_without_app", "wrong_asset", "escalated", "other"}, p.Reason) && eventText(p.Note, 0, 2000)
	case domain.EventConclusionAccepted, domain.EventConclusionRejected:
		p, err := eventPayload[domain.ConclusionPayload](data)
		if err != nil {
			return err
		}
		valid = p.CardSeq >= 0 && (kind == domain.EventConclusionAccepted && eventText(p.Reason, 0, 2000) ||
			kind == domain.EventConclusionRejected && eventText(p.Reason, 1, 2000))
	default:
		return domain.ErrInvalidTransition
	}
	return validate(validateField(nil, "payload", "Invalid event payload.", valid))
}
