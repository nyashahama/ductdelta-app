package brain

import (
	"encoding/json"
	"maps"

	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/llm"
)

func conversation(unit Context, events []domain.Event) []llm.TurnMessage {
	asset := unit.PromptContext
	if asset == "" {
		asset = "{}"
	}
	messages := []llm.TurnMessage{{Role: "user", Text: asset, Cached: true}}
	previousTurnEnd := 0
	for _, event := range events {
		message := llm.TurnMessage{Role: "user"}
		var payload map[string]json.RawMessage
		if err := json.Unmarshal(event.Payload, &payload); err != nil {
			continue
		}
		switch event.Kind {
		case domain.EventStepCard:
			if i := len(messages) - 1; messages[i].Role == "user" {
				previousTurnEnd = i
			}
			message.Role, message.Text = "assistant", string(payload["card"])
		case domain.EventSymptom, domain.EventPhoto, domain.EventTranscript, domain.EventNote,
			domain.EventReading, domain.EventAnswer, domain.EventSkip, domain.EventCorrection,
			domain.EventConclusionRejected, domain.EventFeedback:
			if event.Kind == domain.EventFeedback && string(payload["request_alternative"]) != "true" {
				continue
			}
			if event.Kind == domain.EventSymptom {
				_ = json.Unmarshal(payload["photo_keys"], &message.ImageKeys)
			}
			if event.Kind == domain.EventPhoto {
				var key string
				if json.Unmarshal(payload["key"], &key) == nil && key != "" {
					message.ImageKeys = []string{key}
				}
			}
			cleaned := maps.Clone(payload)
			delete(cleaned, "photo_keys")
			delete(cleaned, "audio_key")
			delete(cleaned, "key")
			wire, _ := json.Marshal(cleaned)
			message.Text = string(event.Kind) + ": " + string(wire)
		default:
			continue
		}
		messages = append(messages, message)
	}
	if previousTurnEnd > 0 {
		messages[previousTurnEnd].Cached = true
	}
	return messages
}
