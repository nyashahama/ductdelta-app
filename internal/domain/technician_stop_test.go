package domain

import "testing"

func TestSafetyReportDoesNotConfuseAccessWithRisk(t *testing.T) {
	safe := []Event{
		{Kind: EventSkip, Payload: []byte(`{"v":1,"for_card_seq":2,"reason":"no_tool"}`)},
		{Kind: EventSkip, Payload: []byte(`{"v":1,"for_card_seq":2,"reason":"no_access"}`)},
		{Kind: EventAnswer, Payload: []byte(`{"v":1,"for_card_seq":2,"choice":"Could not check"}`)},
		{Kind: EventFeedback, Payload: []byte(`{"v":1,"for_card_seq":2,"reason":"already_checked"}`)},
	}
	if UnsafeFrom(safe) != 0 {
		t.Fatal("ordinary blocker stopped the visit")
	}
	report := Event{Kind: EventSkip, Payload: []byte(`{"v":1,"for_card_seq":4,"reason":"unsafe"}`)}
	events := append(safe, report)
	if UnsafeFrom(events) != 4 {
		t.Fatal("report target lost")
	}
	for _, kind := range []EventKind{EventPhoto, EventAudio} {
		if ValidateFieldAction(State{}, events, Event{Kind: kind, Payload: []byte(`{"v":1,"for_card_seq":4}`)}) == nil {
			t.Errorf("accepted new %s answer after stop", kind)
		}
		if err := ValidateFieldAction(State{}, events, Event{Kind: kind, Payload: []byte(`{"v":1}`)}); err != nil {
			t.Errorf("blocked visit evidence: %v", err)
		}
	}
}
