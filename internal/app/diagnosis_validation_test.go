package app

import (
	"encoding/json"
	"errors"
	"testing"

	"github.com/nyashahama/ductdelta-app/internal/domain"
)

func TestValidateTechEventBoundary(t *testing.T) {
	valid := domain.EventID{0: 1, 6: 0x70, 8: 0x80}
	for _, tc := range []struct {
		kind domain.EventKind
		data string
		want error
	}{
		{domain.EventAnswer, `{"v":1,"for_card_seq":1,"text":"Observed"}`, nil},
		{domain.EventStepCard, `{"v":1,"card":{}}`, domain.ErrInvalidTransition},
		{domain.EventNote, `{"v":2,"text":"Observed"}`, domain.ErrValidation},
		{domain.EventNote, `{"v":1,"text":" "}`, domain.ErrValidation},
		{domain.EventReading, `{"v":1,"for_card_seq":1,"quantity":{"value":700,"unit":"VAC"}}`, domain.ErrValidation},
		{domain.EventReading, `{"v":1,"for_card_seq":1,"quantity":{"value":700,"unit":"VAC"},"confirmed_out_of_range":true}`, nil},
		{domain.EventConclusionAccepted, `{"v":1,"card_seq":6}`, nil},
		{domain.EventConclusionRejected, `{"v":1,"card_seq":6,"reason":"Different cause"}`, nil},
		{domain.EventConclusionAccepted, `{"v":1,"card_seq":-1}`, domain.ErrValidation},
		{domain.EventConclusionRejected, `{"v":1,"card_seq":6}`, domain.ErrValidation},
		{domain.EventCorrection, `{"v":1,"corrects_event_id":"01999724-7596-7707-8a20-fd53f31d5d08","replacement":{"v":1,"for_card_seq":2,"text":"Yes"}}`, nil},
		{domain.EventCorrection, `{"v":1,"corrects_seq":3,"expected_result_id":"01999724-7596-7707-8a20-fd53f31d5d08","replacement":{"v":1,"for_card_seq":2,"text":"Yes"}}`, nil},
		{domain.EventCorrection, `{"v":1,"corrects_seq":3,"expected_result_id":"00000000-0000-0000-0000-000000000000","replacement":{"v":1,"for_card_seq":2,"text":"Yes"}}`, domain.ErrValidation},
		{domain.EventCorrection, `{"v":1,"corrects_seq":3,"replacement":{"v":1,"for_card_seq":2,"text":"Yes"}}`, nil},
		{domain.EventCorrection, `{"v":1,"corrects_seq":3,"corrects_event_id":"01999724-7596-7707-8a20-fd53f31d5d08","replacement":{"v":1,"for_card_seq":2,"text":"Yes"}}`, domain.ErrValidation},
		{domain.EventCorrection, `{"v":1,"corrects_event_id":"00000000-0000-0000-0000-000000000000","replacement":{"v":1,"for_card_seq":2,"text":"Yes"}}`, domain.ErrValidation},
		{domain.EventAbandoned, `{"v":1,"reason":"idle_timeout"}`, domain.ErrValidation},
	} {
		err := validateTechEvent(domain.Event{ID: valid, Kind: tc.kind, Payload: json.RawMessage(tc.data)})
		if !errors.Is(err, tc.want) {
			t.Errorf("%s %s = %v, want %v", tc.kind, tc.data, err, tc.want)
		}
	}
}
