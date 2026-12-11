package app

import (
	"context"
	"errors"
	"time"

	"github.com/nyashahama/ductdelta-app/internal/brain"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/llm"
	"github.com/nyashahama/ductdelta-app/internal/store"
)

type OutcomeLabeller struct {
	repo       *store.OutcomeLabels
	classifier *brain.CallbackClassifier
}

func NewOutcomeLabeller(repo *store.OutcomeLabels, classifier *brain.CallbackClassifier) *OutcomeLabeller {
	return &OutcomeLabeller{repo: repo, classifier: classifier}
}
func (l *OutcomeLabeller) Run(ctx context.Context) error { return l.RunAt(ctx, time.Now()) }

func (l *OutcomeLabeller) RunAt(ctx context.Context, now time.Time) error {
	targets, err := l.repo.Due(ctx, now)
	if err != nil {
		return err
	}
	for _, target := range targets {
		if ctx.Err() != nil {
			return errors.Join(err, ctx.Err())
		}
		next := l.label(ctx, target, now)
		if next != nil && !errors.Is(next, domain.ErrNotFound) && !errors.Is(next, store.ErrBrainBudget) {
			err = errors.Join(err, next)
		}
	}
	return err
}

func (l *OutcomeLabeller) label(ctx context.Context, target store.OutcomeTarget, now time.Time) error {
	// Bound work for an asset with unusually dense historical imports. Pending
	// pairs leave the fix eligible for a subsequent labelled batch.
	for range 10 {
		outcome, err := l.repo.Finalize(ctx, target.TenantID, target.ID, now)
		if err != nil || outcome != domain.OutcomePending {
			return err
		}
		started := time.Now()
		claim, err := l.repo.Claim(ctx, target.TenantID, target.ID, now)
		if err != nil || claim == nil {
			return err
		}
		budget := l.repo.ModelBudget()
		reservation, err := budget.Reserve(ctx, target.TenantID, nil, "label_outcome", llm.CallbackCallMaximumUSD)
		if err != nil {
			return errors.Join(err, l.repo.Release(ctx, target.TenantID, *claim))
		}
		decision, usage, err := l.classifier.Classify(ctx, claim.Input)
		if usage.Model != "" {
			record, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
			_, logErr := budget.Settle(record, reservation, usage)
			cancel()
			if logErr != nil {
				return errors.Join(err, logErr)
			}
		}
		if err != nil {
			return errors.Join(err, l.repo.Release(ctx, target.TenantID, *claim))
		}
		if err := l.repo.Save(ctx, target.TenantID, *claim, decision.Related, decision.Rationale, now.Add(time.Since(started))); err != nil {
			return err
		}
	}
	_, err := l.repo.Finalize(ctx, target.TenantID, target.ID, now)
	return err
}
