package web

import (
	"net/http"
	"net/url"
	"strings"
	"testing"

	"github.com/nyashahama/ductdelta-app/internal/domain"
)

func TestVisitHistoryShowsCurrentResultsAndPrivatePhotoLinks(t *testing.T) {
	photo, _ := domain.ParseEventID("01999724-7596-7707-8a20-fd53f31d5d21")
	last, _ := domain.ParseEventID("01999724-7596-7707-8a20-fd53f31d5d22")
	session, _ := domain.ParseSessionID("01999724-7596-7707-8a20-fd53f31d5d23")
	data := fieldSessionData{ID: session, State: domain.State{Status: domain.SessionActive}, Events: []domain.Event{
		{Kind: domain.EventSymptom, Seq: 1, ID: photo, Payload: []byte(`{"v":1,"text":"Rattle","photo_keys":["private/key","private/key2"]}`)},
		{Kind: domain.EventReading, Seq: 3, Payload: []byte(`{"v":1,"for_card_seq":2,"quantity":{"value":120,"unit":"VAC"}}`)},
		{Kind: domain.EventCorrection, Seq: 4, Payload: []byte(`{"v":1,"corrects_seq":3,"replacement":{"v":1,"for_card_seq":2,"quantity":{"value":220,"unit":"VAC"}}}`)},
		{Kind: domain.EventCorrection, Seq: 5, ID: last, Payload: []byte(`{"v":1,"corrects_seq":3,"replacement":{"v":1,"for_card_seq":2,"quantity":{"value":230,"unit":"VAC"}}}`)},
		{Kind: domain.EventPhoto, Seq: 6, Payload: []byte(`{"v":1,"key":"private/other","caption":"Display"}`)},
		{Kind: domain.EventTranscript, Seq: 7, Payload: []byte(`{"v":1,"text":"Buzzing sound"}`)},
	}}
	for _, canEdit := range []bool{false, true} {
		var out strings.Builder
		if err := fieldTranscript(data, canEdit).Render(t.Context(), &out); err != nil {
			t.Fatal(err)
		}
		html := out.String()
		for _, term := range []string{"120 VAC", "220 VAC", "230 VAC", "Buzzing sound", "Display", "/v1/sessions/" + session.String() + "/events/" + photo.String() + "/photos/2"} {
			if !strings.Contains(html, term) {
				t.Errorf("missing %s", term)
			}
		}
		if strings.Contains(html, "private/") || strings.Count(html, "Replaced") != 2 {
			t.Errorf("history: %s", html)
		}
		if canEdit && (strings.Count(html, "Correct this result") != 1 || !strings.Contains(html, `name="expected_result_id" value="`+last.String()) || !strings.Contains(html, `name="corrects_seq" value="3"`)) {
			t.Errorf("current correction missing: %s", html)
		}
		if !canEdit && strings.Contains(html, "<form") {
			t.Errorf("lead could edit a technician's reading")
		}
	}
	req := &http.Request{PostForm: url.Values{"kind": {"correction"}, "replacement": {"answer"}, "for_card_seq": {"2"}, "corrects_seq": {"3"}, "expected_result_id": {last.String()}, "answer": {"Stops"}}}
	_, payload, err := buildDiagnosisEvent(req)
	correction, ok := payload.(domain.CorrectionInput)
	if err != nil || !ok || correction.ExpectedResultID == nil || *correction.ExpectedResultID != last {
		t.Errorf("stale form protection: %+v, %v", payload, err)
	}
}
