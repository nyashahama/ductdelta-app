package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"strings"
	"unicode"
	"unicode/utf8"
)

type technicianFact struct {
	Match  string `json:"match,omitempty"`
	Answer string `json:"answer"`
}

type technicianFacts []technicianFact

func (facts *technicianFacts) UnmarshalJSON(raw []byte) error {
	if len(raw) > 16<<10 || !utf8.Valid(raw) {
		return errors.New("invalid technician observations")
	}
	var decoded []technicianFact
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&decoded); err != nil || len(decoded) > 16 {
		return errors.New("invalid technician observations")
	}
	for i, fact := range decoded {
		match, answer := strings.TrimSpace(fact.Match), strings.TrimSpace(fact.Answer)
		if len(match) > 100 || len(answer) > 256 || answer == "" ||
			strings.ContainsFunc(fact.Match+fact.Answer, unicode.IsControl) {
			return errors.New("invalid technician observation")
		}
		decoded[i] = technicianFact{Match: match, Answer: answer}
	}
	*facts = decoded
	return nil
}
