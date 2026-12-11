package llm

import (
	"encoding/json"
	"fmt"
	"sync"

	"github.com/google/jsonschema-go/jsonschema"
	"github.com/nyashahama/ductdelta-app/internal/domain"
)

var outputContract = sync.OnceValues(func() (*jsonschema.Resolved, error) {
	data, err := json.Marshal(stepSchema())
	if err != nil {
		return nil, err
	}
	var schema jsonschema.Schema
	if err := json.Unmarshal(data, &schema); err != nil {
		return nil, err
	}
	return schema.Resolve(nil)
})

// DecodeStepOutput checks the actual response against the same wire contract
// supplied to the model. Domain validation then applies value and safety rules.
func DecodeStepOutput(data json.RawMessage) (domain.StepCard, error) {
	var card domain.StepCard
	if len(data) > 64<<10 {
		return card, fmt.Errorf("%w: card exceeds size limit", domain.ErrInvalidCard)
	}
	schema, err := outputContract()
	if err != nil {
		return card, err
	}
	var value any
	if err := json.Unmarshal(data, &value); err != nil || schema.Validate(value) != nil {
		return card, fmt.Errorf("%w: card fields do not match the required schema", domain.ErrInvalidCard)
	}
	if err := json.Unmarshal(data, &card); err != nil {
		return card, domain.ErrInvalidCard
	}
	return card, nil
}
