package main

import (
	"context"
	"errors"
	"math"
	"strings"
	"time"

	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/llm"
	"github.com/nyashahama/ductdelta-app/internal/store"
)

type technicianSelector interface {
	SelectBenchFact(context.Context, string, []string) (*int, llm.TurnUsage, error)
}

type benchReservation struct {
	db       store.CallReservation
	microUSD int64
}

func (r *liveBench) reserve(ctx context.Context, tenant domain.TenantID, maximumUSD float64) (benchReservation, error) {
	maximum := int64(math.Ceil(maximumUSD * 1e6))
	if r.committed+maximum > r.ceiling {
		return benchReservation{}, store.ErrBrainBudget
	}
	reservation, err := r.budget.Reserve(ctx, tenant, nil, "bench", maximumUSD)
	if err != nil {
		return benchReservation{}, err
	}
	r.committed += maximum
	r.unresolved += maximum
	return benchReservation{db: reservation, microUSD: maximum}, nil
}

func (r *liveBench) settle(ctx context.Context, reserved benchReservation, total *benchmarkUsage, call llm.TurnUsage) (string, error) {
	if call.Model == "" || call.CostUSD < 0 || math.IsNaN(call.CostUSD) || math.IsInf(call.CostUSD, 0) {
		return "", errors.New("model usage is unresolved")
	}
	if call.CostUSD > 1000 {
		r.committed = r.ceiling
		return "", store.ErrBrainBudget
	}
	total.record(call)
	record, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer cancel()
	id, err := r.budget.Settle(record, reserved.db, call)
	// Settle returns this typed overrun only after recording the larger charge.
	if err == nil || id != "" && errors.Is(err, store.ErrBrainBudget) {
		r.committed += int64(math.Ceil(call.CostUSD*1e6)) - reserved.microUSD
		r.unresolved -= reserved.microUSD
	}
	return id, err
}

func (r *liveBench) technicianAnswer(ctx context.Context, tenant domain.TenantID, card domain.ValidatedCard,
	facts technicianFacts, total *benchmarkUsage,
) (string, error) {
	const unknown = "I do not have an observation for that question."
	question := card.Title + "\n" + card.Instruction
	questionLower := strings.ToLower(question)
	answers := make([]string, 0, len(facts))
	for _, fact := range facts {
		if fact.Match != "" && strings.Contains(questionLower, strings.ToLower(fact.Match)) {
			return fact.Answer, nil
		}
		answers = append(answers, fact.Answer)
	}
	if len(answers) == 0 || r.technician == nil || len(question) > 4096 {
		return unknown, nil
	}
	reserved, err := r.reserve(ctx, tenant, llm.BenchFactMaximumUSD)
	if err != nil {
		return "", err
	}
	choice, usage, err := r.technician.SelectBenchFact(ctx, question, answers)
	if usage.Model != "" {
		_, settleErr := r.settle(ctx, reserved, total, usage)
		err = errors.Join(err, settleErr)
	}
	if err != nil {
		return "", err
	}
	if choice == nil {
		return unknown, nil
	}
	if *choice < 0 || *choice >= len(answers) {
		return "", errors.New("technician model selected an unavailable observation")
	}
	return answers[*choice], nil
}
