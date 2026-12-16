package domain

import (
	"encoding/json"
	"fmt"
	"slices"
)

const StateVersion = 1

type Awaiting struct {
	CardSeq  int64     `json:"card_seq"`
	Kind     StepKind  `json:"kind"`
	Expected *Expected `json:"expected,omitempty"`
	Choices  []string  `json:"choices"`
}

type Symptom struct {
	Text      string      `json:"text"`
	PhotoKeys []UploadKey `json:"photo_keys"`
}

type Finding struct {
	CardSeq        int64     `json:"card_seq"`
	EventSeq       int64     `json:"event_seq"`
	Kind           EventKind `json:"kind"`
	Quantity       *Quantity `json:"quantity,omitempty"`
	Choice         string    `json:"choice,omitempty"`
	Text           string    `json:"text,omitempty"`
	Reason         string    `json:"reason,omitempty"`
	Key            UploadKey `json:"key,omitempty"`
	CorrectedBySeq *int64    `json:"corrected_by_seq"`
}

type SessionError struct {
	ForSeq  int64  `json:"for_seq"`
	Code    string `json:"code"`
	Message string `json:"message"`
}

type State struct {
	V           int           `json:"v"`
	Status      SessionStatus `json:"status"`
	StepNumber  int           `json:"step_number"`
	Awaiting    *Awaiting     `json:"awaiting"`
	Symptom     *Symptom      `json:"symptom"`
	Findings    []Finding     `json:"findings"`
	Hypotheses  []Hypothesis  `json:"hypotheses"`
	SourcesSeen []string      `json:"sources_seen"`
	Conclusion  *Conclusion   `json:"conclusion"`
	LastError   *SessionError `json:"last_error"`
}

// EffectiveFindings returns the findings that have not been superseded by corrections.
func (s State) EffectiveFindings() []Finding {
	effective := make([]Finding, 0, len(s.Findings))
	for _, finding := range s.Findings {
		if finding.CorrectedBySeq == nil {
			effective = append(effective, finding)
		}
	}
	return effective
}

func (s *State) reopen() {
	s.Status = SessionActive
	s.Conclusion = nil
	s.Awaiting = nil
}

type reducer struct {
	state         State
	sourceIDs     map[string]bool
	audio         map[int64]AudioPayload
	cards         map[int64]Awaiting
	latestCardSeq int64
	stopped       bool
	effective     map[int64]int // Original reading or answer seq to effective finding index.
}

// Reduce rebuilds the state from a session's log in ascending seq order. The close-out
// transaction applies Session.Close separately because the log has no close event.
func Reduce(events []Event) (State, error) {
	r := reducer{
		state:     State{V: StateVersion, Findings: []Finding{}, Hypotheses: []Hypothesis{}, SourcesSeen: []string{}},
		sourceIDs: make(map[string]bool),
		audio:     make(map[int64]AudioPayload),
		cards:     make(map[int64]Awaiting),
		effective: make(map[int64]int),
	}
	for i, event := range events {
		if event.Seq != int64(i+1) || (i == 0) != (event.Kind == EventSymptom) {
			return State{}, fmt.Errorf("%w: unexpected sequence or first event at seq %d", ErrInvalidTransition, event.Seq)
		}
		if err := r.fold(event); err != nil {
			return State{}, fmt.Errorf("session event %d (%s): %w", event.Seq, event.Kind, err)
		}
	}
	return r.state, nil
}

func decodePayload[P any](raw json.RawMessage) (P, error) {
	var p P
	var version PayloadVersion
	if err := json.Unmarshal(raw, &version); err != nil || version.V != 1 {
		return p, fmt.Errorf("%w: expected an event with payload version 1", ErrInvalidTransition)
	}
	if err := json.Unmarshal(raw, &p); err != nil {
		return p, fmt.Errorf("%w: invalid payload: %v", ErrInvalidTransition, err)
	}
	return p, nil
}

func (r *reducer) fold(event Event) error {
	s := &r.state
	// A generation that lost its lease can be recorded even after abandonment.
	if s.Status == SessionAbandoned && event.Kind != EventSupersededCard {
		return ErrInvalidTransition
	}
	switch event.Kind {
	case EventSymptom:
		p, err := decodePayload[SymptomPayload](event.Payload)
		if err != nil {
			return err
		}
		s.Symptom = &Symptom{Text: p.Text, PhotoKeys: append([]UploadKey{}, p.PhotoKeys...)}
		s.Status = SessionActive
	case EventStepCard:
		return r.step(event)
	case EventReading, EventAnswer, EventSkip:
		finding, err := decodeFinding(event.Kind, event.Seq, event.Payload)
		if err != nil {
			return err
		}
		// T1 may serialize multiple responses for the same latest card.
		// Another device can advance before an offline safety report arrives.
		// Still validate the original target, and never discard a reported risk.
		if (s.Status != SessionActive || finding.CardSeq != r.latestCardSeq) && UnsafeTarget(event) == 0 {
			return ErrInvalidTransition
		}
		if err := r.validateFinding(finding); err != nil {
			return err
		}
		if event.Kind != EventSkip {
			r.effective[event.Seq] = len(s.Findings)
		}
		r.record(finding)
	case EventCorrection:
		return r.correct(event)
	case EventFeedback:
		p, err := decodePayload[FeedbackPayload](event.Payload)
		if err != nil {
			return err
		}
		if _, ok := r.cards[p.ForCardSeq]; !ok {
			return ErrInvalidTransition
		}
		if p.RequestAlternative {
			s.reopen()
		}
	case EventConclusionAccepted, EventConclusionRejected:
		p, err := decodePayload[ConclusionPayload](event.Payload)
		if err != nil {
			return err
		}
		if s.Status != SessionConcluded || s.Awaiting == nil || s.Awaiting.CardSeq != p.CardSeq {
			return ErrInvalidTransition
		}
		if event.Kind == EventConclusionRejected {
			s.reopen()
		}
	case EventPhoto, EventAudio, EventTranscript:
		return r.attachment(event)
	case EventError:
		p, err := decodePayload[ErrorPayload](event.Payload)
		if err != nil {
			return err
		}
		s.LastError = &SessionError{ForSeq: p.ForSeq, Code: p.Code, Message: p.Message}
	case EventResumed:
		if s.Status != SessionActive || s.LastError == nil {
			return ErrInvalidTransition
		}
		if _, err := decodePayload[PayloadVersion](event.Payload); err != nil {
			return err
		}
		s.LastError = nil
	case EventAbandoned:
		if _, err := decodePayload[AbandonedPayload](event.Payload); err != nil {
			return err
		}
		s.Status, s.Awaiting = SessionAbandoned, nil
	case EventSupersededCard:
		_, err := decodePayload[SupersededCardPayload](event.Payload)
		return err
	case EventNote:
		_, err := decodePayload[NotePayload](event.Payload)
		return err
	default:
		return ErrInvalidTransition
	}
	return nil
}

func (r *reducer) step(event Event) error {
	p, err := decodePayload[StepCardPayload](event.Payload)
	if err != nil {
		return err
	}
	s := &r.state
	if p.Validation.TechnicianStopped && p.Validation.Escalation && p.Card.Kind == StepAsk {
		r.stopped = true
		s.reopen()
		s.LastError = nil
	}
	if s.Status != SessionActive || p.StepNumber != s.StepNumber+1 {
		return ErrInvalidTransition
	}
	if p.Card.Kind == StepConclude {
		if p.Card.Conclusion == nil || !slices.ContainsFunc(p.Card.Citations, func(c Citation) bool { return c.Verified }) {
			return ErrInvalidTransition
		}
		s.Status, s.Conclusion = SessionConcluded, p.Card.Conclusion
	}
	s.StepNumber++
	s.Awaiting = &Awaiting{
		CardSeq: event.Seq, Kind: p.Card.Kind, Expected: p.Card.Expected,
		Choices: append([]string{}, p.Card.Choices...),
	}
	r.cards[event.Seq] = *s.Awaiting
	r.latestCardSeq = event.Seq
	s.Hypotheses = append([]Hypothesis{}, p.Card.Hypotheses...)
	for _, id := range p.SourcesSeen {
		if !r.sourceIDs[id] {
			r.sourceIDs[id] = true
			s.SourcesSeen = append(s.SourcesSeen, id)
		}
	}
	return nil
}

func (r *reducer) record(finding Finding) {
	r.state.Findings = append(r.state.Findings, finding)
	r.state.Awaiting = nil
}

func (r *reducer) correct(event Event) error {
	p, err := decodePayload[CorrectionPayload](event.Payload)
	if err != nil {
		return err
	}
	index, ok := r.effective[p.CorrectsSeq]
	if !ok {
		return ErrInvalidTransition
	}
	old := &r.state.Findings[index]
	if p.ExpectedResultSeq != 0 && p.ExpectedResultSeq != old.EventSeq {
		return ErrInvalidTransition
	}
	replacement, err := decodeFinding(old.Kind, event.Seq, p.Replacement)
	if err != nil {
		return err
	}
	if old.CardSeq != replacement.CardSeq {
		return ErrInvalidTransition
	}
	if err := r.validateFinding(replacement); err != nil {
		return err
	}
	old.CorrectedBySeq = &event.Seq
	r.effective[p.CorrectsSeq] = len(r.state.Findings)
	if r.stopped {
		r.state.Findings = append(r.state.Findings, replacement)
		return nil
	}
	r.record(replacement)
	r.state.reopen()
	return nil
}

func (r *reducer) validateFinding(finding Finding) error {
	card, ok := r.cards[finding.CardSeq]
	if !ok {
		return ErrInvalidTransition
	}
	switch finding.Kind {
	case EventReading:
		if card.Kind != StepTest || card.Expected == nil {
			return ErrInvalidTransition
		}
		_, err := WithinExpected(*finding.Quantity, *card.Expected)
		return err
	case EventAnswer:
		if (card.Kind != StepAsk && card.Kind != StepInspect) ||
			(finding.Choice != "" && len(card.Choices) > 0 && !slices.Contains(card.Choices, finding.Choice)) {
			return ErrInvalidTransition
		}
	case EventSkip:
		if card.Kind == StepConclude {
			return ErrInvalidTransition
		}
	}
	return nil
}

func decodeFinding(kind EventKind, seq int64, raw json.RawMessage) (Finding, error) {
	finding := Finding{EventSeq: seq, Kind: kind}
	switch kind {
	case EventReading:
		p, err := decodePayload[ReadingPayload](raw)
		if err != nil {
			return Finding{}, err
		}
		if err := ValidateReading(p.Quantity, p.ConfirmedOutOfRange); err != nil {
			return Finding{}, err
		}
		finding.CardSeq, finding.Quantity = p.ForCardSeq, &p.Quantity
	case EventAnswer:
		p, err := decodePayload[AnswerPayload](raw)
		if err != nil {
			return Finding{}, err
		}
		if p.Choice == "" && p.Text == "" {
			return Finding{}, ErrInvalidTransition
		}
		finding.CardSeq, finding.Choice, finding.Text = p.ForCardSeq, p.Choice, p.Text
	case EventSkip:
		p, err := decodePayload[SkipPayload](raw)
		if err != nil {
			return Finding{}, err
		}
		finding.CardSeq, finding.Reason = p.ForCardSeq, p.Reason
	}
	return finding, nil
}

func (r *reducer) attachment(event Event) error {
	awaiting := r.state.Awaiting
	switch event.Kind {
	case EventPhoto:
		p, err := decodePayload[PhotoPayload](event.Payload)
		if err != nil {
			return err
		}
		if awaiting != nil && awaiting.Kind == StepInspect && awaiting.CardSeq == p.ForCardSeq {
			r.record(Finding{CardSeq: p.ForCardSeq, EventSeq: event.Seq, Kind: EventPhoto, Key: p.Key})
		}
	case EventAudio:
		p, err := decodePayload[AudioPayload](event.Payload)
		if err != nil {
			return err
		}
		r.audio[event.Seq] = p
	case EventTranscript:
		p, err := decodePayload[TranscriptPayload](event.Payload)
		if err != nil {
			return err
		}
		audio, ok := r.audio[p.AudioSeq]
		if !ok {
			return ErrInvalidTransition
		}
		if awaiting != nil && (awaiting.Kind == StepAsk || awaiting.Kind == StepInspect) && awaiting.CardSeq == audio.ForCardSeq {
			r.record(Finding{CardSeq: audio.ForCardSeq, EventSeq: event.Seq, Kind: EventTranscript, Text: p.Text})
		}
	}
	return nil
}
