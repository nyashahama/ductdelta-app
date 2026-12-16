package brain

import (
	"encoding/json"
	"maps"

	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/llm"
)

func conversation(unit Context, events []domain.Event) []llm.TurnMessage {
	asset := promptAsset(unit.PromptContext)
	messages := []llm.TurnMessage{{Role: "user", Text: asset, Cached: true}}
	previousTurnEnd := 0
	steps := make(map[int64]json.RawMessage)
	for _, event := range events {
		message := llm.TurnMessage{Role: "user"}
		var payload map[string]json.RawMessage
		if err := json.Unmarshal(event.Payload, &payload); err != nil {
			continue
		}
		switch event.Kind {
		case domain.EventStepCard:
			steps[event.Seq] = payload["step_number"]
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
			labelResult(steps, event, cleaned)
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

// A correction can arrive after several more questions. Keep the original
// prompt prefix stable and identify which earlier result it supersedes.
func labelResult(steps map[int64]json.RawMessage, event domain.Event, payload map[string]json.RawMessage) {
	var ref json.RawMessage
	switch event.Kind {
	case domain.EventReading, domain.EventAnswer, domain.EventSkip:
		ref = payload["for_card_seq"]
		payload["event_seq"], _ = json.Marshal(event.Seq)
	case domain.EventCorrection:
		ref = payload["corrects_seq"]
		delete(payload, "expected_result_seq")
	default:
		return
	}
	var seq int64
	if json.Unmarshal(ref, &seq) == nil && steps[seq] != nil {
		payload["step_number"] = steps[seq]
		steps[event.Seq] = steps[seq]
	}
}

// Keep the session-start nameplate and reported symptoms stable. Repair
// evidence can be corrected or recalled while this visit is open. Retrieve
// it through the current, scoped repair tools instead of the frozen copy.
func promptAsset(raw string) string {
	var asset map[string]json.RawMessage
	if json.Unmarshal([]byte(raw), &asset) != nil || asset == nil {
		return "{}"
	}
	if data, ok := asset["recent_jobs"]; ok {
		var jobs []map[string]json.RawMessage
		if json.Unmarshal(data, &jobs) != nil {
			delete(asset, "recent_jobs")
		} else {
			for _, job := range jobs {
				for key := range job {
					switch key {
					case "job_id", "opened_at", "status", "reported_fault":
					default:
						delete(job, key)
					}
				}
			}
			asset["recent_jobs"], _ = json.Marshal(jobs)
		}
	}
	result, _ := json.Marshal(asset)
	return string(result)
}
