package llm

import (
	"bytes"
	"encoding/json"
)

var evidenceCriteria = []string{"source_support", "observations_consistent", "action_supported", "parts_supported"}

func evidenceSchema() map[string]any {
	fields := make(map[string]any, len(evidenceCriteria))
	for _, key := range evidenceCriteria {
		fields[key] = map[string]any{"type": "boolean"}
	}
	return object(fields, evidenceCriteria...)
}

// EvidenceAccepted requires each expected key exactly once. Decoding into a
// struct would silently accept duplicate keys with contradictory decisions.
func EvidenceAccepted(result TurnResult) bool {
	data := result.Output
	if len(result.Calls) > 0 || len(data) > 1024 || !json.Valid(data) ||
		(result.Usage.StopReason != "" && result.Usage.StopReason != "end_turn") {
		return false
	}
	dec := json.NewDecoder(bytes.NewReader(data))
	if first, err := dec.Token(); err != nil || first != json.Delim('{') {
		return false
	}
	remaining := make(map[string]bool, len(evidenceCriteria))
	for _, key := range evidenceCriteria {
		remaining[key] = true
	}
	for dec.More() {
		key, err := dec.Token()
		if err != nil {
			return false
		}
		name, ok := key.(string)
		if !ok || !remaining[name] {
			return false
		}
		value, err := dec.Token()
		if err != nil || value != true {
			return false
		}
		delete(remaining, name)
	}
	return len(remaining) == 0
}
