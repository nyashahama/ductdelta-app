package domain

import (
	"encoding/json"
	"errors"
	"slices"
	"testing"
)

func logged(seq int64, kind EventKind, payload string) Event {
	return Event{Seq: seq, Kind: kind, Payload: json.RawMessage(payload)}
}

func TestReduceChangesToConclusionAndFindings(t *testing.T) {
	events := []Event{
		logged(1, EventSymptom, `{"v":1,"text":"Unit fault","source":"typed","photo_keys":[]}`),
		logged(2, EventStepCard, `{"v":1,"card":{"kind":"test","expected":{"value":24,"unit":"VAC","tolerance":3},"hypotheses":[{"cause":"first","likelihood":0.2}]},"sources_seen":["one"],"step_number":1}`),
		logged(3, EventReading, `{"v":1,"for_card_seq":2,"quantity":{"value":2.4,"unit":"VAC"}}`),
		logged(4, EventSupersededCard, `{"v":1,"card":{"kind":"test"},"sources_seen":["ignored"],"step_number":9}`),
		logged(5, EventStepCard, `{"v":1,"card":{"kind":"conclude","conclusion":{"cause":"draft"},"hypotheses":[{"cause":"draft","likelihood":0.8}],"citations":[{"id":"two","source":"page","verified":true}]},"sources_seen":["two","one","three"],"step_number":2}`),
		logged(6, EventConclusionAccepted, `{"v":1,"card_seq":5}`),
		logged(7, EventCorrection, `{"v":1,"corrects_seq":3,"replacement":{"v":1,"for_card_seq":2,"quantity":{"value":24,"unit":"VAC"}}}`),
		logged(8, EventCorrection, `{"v":1,"corrects_seq":3,"replacement":{"v":1,"for_card_seq":2,"quantity":{"value":25,"unit":"VAC"}}}`),
	}
	state, err := Reduce(events[:6])
	if err != nil || state.Status != SessionConcluded || state.Conclusion == nil || state.Conclusion.Cause != "draft" || state.StepNumber != 2 ||
		!slices.Equal(state.SourcesSeen, []string{"one", "two", "three"}) {
		t.Fatalf("concluded state = %+v, %v", state, err)
	}
	state, err = Reduce(events)
	if err != nil || state.Status != SessionActive || state.Conclusion != nil || state.Awaiting != nil || state.Symptom.Text != "Unit fault" {
		t.Fatalf("corrected state = %+v, %v", state, err)
	}
	got := state.EffectiveFindings()
	if len(state.Findings) != 3 || len(got) != 1 || got[0].Quantity == nil || got[0].Quantity.Value != 25 ||
		got[0].EventSeq != 8 || got[0].CardSeq != 2 {
		t.Errorf("findings = %+v, effective = %+v", state.Findings, got)
	}
}

func TestReduceAttachmentsAndRecovery(t *testing.T) {
	events := []Event{
		logged(1, EventSymptom, `{"v":1,"text":"Unit fault","source":"typed","photo_keys":[]}`),
		logged(2, EventStepCard, `{"v":1,"card":{"kind":"inspect","choices":["Normal"],"hypotheses":[]},"step_number":1}`),
		logged(3, EventPhoto, `{"v":1,"key":"t/asset/photo.jpg"}`),
		logged(4, EventPhoto, `{"v":1,"key":"t/asset/reading.jpg","for_card_seq":2}`),
		logged(5, EventError, `{"v":1,"for_seq":4,"code":"brain_unavailable","message":"try again"}`),
		logged(6, EventResumed, `{"v":1}`),
		logged(7, EventStepCard, `{"v":1,"card":{"kind":"ask","hypotheses":[]},"step_number":2}`),
		logged(8, EventAudio, `{"v":1,"key":"t/asset/audio","for_card_seq":7,"duration_ms":1000}`),
		logged(9, EventTranscript, `{"v":1,"audio_seq":8,"text":"Normal","confidence":0.99,"provider":"synthetic"}`),
		logged(10, EventAbandoned, `{"v":1,"reason":"other"}`),
	}
	state, err := Reduce(events[:5])
	if err != nil || state.LastError == nil || state.LastError.Code != "brain_unavailable" || len(state.Findings) != 1 ||
		state.Findings[0].Key != "t/asset/reading.jpg" || state.Awaiting != nil {
		t.Fatalf("error state = %+v, %v", state, err)
	}
	state, err = Reduce(events)
	if err != nil || state.LastError != nil || state.Awaiting != nil || state.Status != SessionAbandoned || len(state.Findings) != 2 ||
		state.Findings[1].Text != "Normal" {
		t.Fatalf("abandoned state = %+v, %v", state, err)
	}
}

func TestReduceRejectsUnrecognizableEvents(t *testing.T) {
	symptom := logged(1, EventSymptom, `{"v":1,"text":"Unit fault","source":"typed","photo_keys":[]}`)
	for _, event := range []Event{
		logged(2, EventNote, `{"v":2,"text":"future"}`),
		logged(2, EventNote, `{`),
		logged(2, "unrecognized", `{"v":1}`),
		logged(3, EventNote, `{"v":1,"text":"skips 2"}`),
		logged(2, EventCorrection, `{"v":1,"corrects_seq":1,"replacement":{"v":1,"for_card_seq":2,"quantity":{"value":25,"unit":"VAC"}}}`),
		logged(2, EventStepCard, `{"v":1,"card":{"kind":"conclude","conclusion":{"cause":"draft"},"citations":[{"id":"unverified","source":"page","verified":false}]},"step_number":1}`),
	} {
		if _, err := Reduce([]Event{symptom, event}); !errors.Is(err, ErrInvalidTransition) {
			t.Errorf("Reduce event %+v = %v", event, err)
		}
	}
}

func TestReduceReadingAndAnswerUseStoredCard(t *testing.T) {
	symptom := logged(1, EventSymptom, `{"v":1,"text":"Unit fault","source":"typed","photo_keys":[]}`)
	testCard := logged(2, EventStepCard, `{"v":1,"card":{"kind":"test","expected":{"value":24,"unit":"VAC"}},"step_number":1}`)
	askCard := logged(2, EventStepCard, `{"v":1,"card":{"kind":"ask","choices":["Normal","Degraded"]},"step_number":1}`)
	for _, tc := range []struct {
		card, reply Event
	}{
		{testCard, logged(3, EventReading, `{"v":1,"for_card_seq":2,"quantity":{"value":24,"unit":"VDC"}}`)},
		{testCard, logged(3, EventReading, `{"v":1,"for_card_seq":1,"quantity":{"value":24,"unit":"VAC"}}`)},
		{testCard, logged(3, EventAnswer, `{"v":1,"for_card_seq":2,"text":"done"}`)},
		{askCard, logged(3, EventAnswer, `{"v":1,"for_card_seq":2,"choice":"different choice"}`)},
	} {
		if _, err := Reduce([]Event{symptom, tc.card, tc.reply}); err == nil {
			t.Errorf("accepted invalid response %s to %s", tc.reply.Payload, tc.card.Payload)
		}
	}
	valid := `{"v":1,"for_card_seq":2,"quantity":{"value":24,"unit":"VAC"}}`
	state, err := Reduce([]Event{symptom, testCard, logged(3, EventReading, valid), logged(4, EventReading, valid)})
	if err != nil || len(state.Findings) != 2 || state.Awaiting != nil {
		t.Errorf("serialized concurrent readings = %+v, %v", state, err)
	}
}
