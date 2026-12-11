package app

import (
	"context"
	"errors"
	"fmt"
	"io"
	"strings"
	"time"

	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/llm"
	"github.com/nyashahama/ductdelta-app/internal/providers/blob"
	"github.com/nyashahama/ductdelta-app/internal/store"
)

var (
	ErrManualBatchPending = store.ErrManualBatchPending
	ErrManualBatchFailed  = store.ErrManualBatchFailed
)

type ManualBatches struct {
	repo     *store.LibraryStore
	budget   *store.ModelBudget
	analyzer *llm.ManualAnalyzer
	objects  blob.Store
}

func NewManualBatches(repo *store.LibraryStore, budget *store.ModelBudget, analyzer *llm.ManualAnalyzer, objects blob.Store) *ManualBatches {
	return &ManualBatches{repo: repo, budget: budget, analyzer: analyzer, objects: objects}
}

func (s *ManualBatches) Analyze(ctx context.Context, page domain.ProcessPage, text string) (llm.ManualAnalysis, error) {
	return s.analyzer.AnalyzeBatched(ctx, text, func(ctx context.Context, prompt llm.ManualBatchPrompt) (string, error) {
		return s.repo.ManualBatchOutput(ctx, page, prompt)
	})
}

func (s *ManualBatches) Schedule(ctx context.Context) error {
	if err := s.repo.CheckIngestAdmission(ctx); err != nil {
		if errors.Is(err, domain.ErrStoragePressure) {
			return nil
		}
		return err
	}
	tenants, err := s.repo.DueManualBatchTenants(ctx)
	if err != nil {
		return err
	}
	var result error
	for _, tenant := range tenants {
		if ctx.Err() != nil {
			return errors.Join(result, ctx.Err())
		}
		result = errors.Join(result, s.repo.EnqueueManualBatchTenant(ctx, tenant))
	}
	return result
}

func (s *ManualBatches) RunTenantCycle(ctx context.Context, tenant domain.TenantID) error {
	if err := s.repo.CheckIngestAdmission(ctx); err != nil {
		return err
	}
	active, err := s.repo.ManualBatchTenantActive(ctx, tenant)
	if err != nil || !active {
		return err
	}
	return errors.Join(s.checkActive(ctx, tenant), s.submitQueued(ctx, tenant))
}

func (s *ManualBatches) submitQueued(ctx context.Context, tenant domain.TenantID) error {
	calls, err := s.repo.ClaimManualBatch(ctx, tenant)
	if err != nil || len(calls) == 0 {
		return err
	}
	group := calls[0].Group
	reservations := make(map[string]store.CallReservation)
	var delayed []string
	var requests []llm.ManualBatchRequest
	for _, call := range calls {
		png, err := s.batchImage(ctx, tenant, call.ImageKey)
		if err != nil {
			// No provider call has happened. Release only this unsent group's reservations.
			return errors.Join(err, s.releaseBeforeSend(ctx, tenant, reservations), s.repo.FailManualBatchPreparation(ctx, tenant, group))
		}
		reserved, err := s.budget.Reserve(ctx, tenant, nil, call.Prompt.Purpose, llm.ManualBatchMaximumUSD)
		if errors.Is(err, store.ErrBrainBudget) {
			delayed = append(delayed, call.ID)
			continue
		}
		if err != nil {
			return errors.Join(err, s.releaseBeforeSend(ctx, tenant, reservations))
		}
		reservations[call.ID] = reserved
		requests = append(requests, llm.ManualBatchRequest{CustomID: call.ID, Prompt: call.Prompt, PNG: png})
	}
	if err := s.repo.StartManualBatchDispatch(ctx, tenant, group, reservations, delayed); err != nil {
		return errors.Join(err, s.releaseBeforeSend(ctx, tenant, reservations))
	}
	if len(requests) == 0 {
		return nil
	}

	submit, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	id, err := s.analyzer.SubmitManualBatch(submit, requests)
	state, stop := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer stop()
	if err != nil {
		// The provider may already have accepted the custom IDs. The original
		// reservation and queued rows must not be used for a second POST.
		return errors.Join(err, s.repo.HoldUncertainManualBatch(state, tenant, group))
	}
	return s.repo.AttachManualBatch(state, tenant, group, id)
}

func (s *ManualBatches) releaseBeforeSend(ctx context.Context, tenant domain.TenantID, reservations map[string]store.CallReservation) error {
	cleanup, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer cancel()
	return s.repo.ReleaseUnsentManualBatchReservations(cleanup, tenant, reservations)
}

func (s *ManualBatches) batchImage(ctx context.Context, tenant domain.TenantID, key string) ([]byte, error) {
	if !strings.HasPrefix(key, "t/"+tenant.String()+"/pages/") {
		return nil, fmt.Errorf("invalid staged manual image key")
	}
	body, err := s.objects.Get(ctx, key)
	if err != nil {
		return nil, err
	}
	defer func() { _ = body.Close() }()
	const limit = 12 << 20
	contents, err := io.ReadAll(io.LimitReader(body, limit+1))
	if err != nil {
		return nil, err
	}
	if len(contents) > limit || len(contents) == 0 {
		return nil, fmt.Errorf("invalid staged manual image length")
	}
	return contents, nil
}

func (s *ManualBatches) checkActive(ctx context.Context, tenant domain.TenantID) error {
	calls, err := s.repo.NextManualBatch(ctx, tenant)
	if err != nil || len(calls) == 0 {
		return err
	}
	group := calls[0]
	if group.ProviderID != "" {
		return s.poll(ctx, tenant, calls, group.ProviderID)
	}
	if group.DispatchedAt == nil {
		return s.repo.HoldUncertainManualBatch(ctx, tenant, group.Group)
	}
	candidates, err := s.analyzer.ManualBatchCandidates(ctx, group.DispatchedAt.Add(-time.Minute), len(calls))
	if err != nil {
		return errors.Join(err, s.repo.HoldUncertainManualBatch(ctx, tenant, group.Group))
	}
	var matched string
	var results []llm.ManualBatchResult
	for _, candidate := range candidates {
		outputs, ready, err := s.analyzer.PollManualBatch(ctx, candidate)
		if err != nil {
			return errors.Join(err, s.repo.HoldUncertainManualBatch(ctx, tenant, group.Group))
		}
		if ready && matchesBatch(calls, outputs) {
			if matched != "" && matched != candidate {
				// More than one candidate is itself ambiguous. Record the hold.
				return s.repo.HoldUncertainManualBatch(ctx, tenant, group.Group)
			}
			matched, results = candidate, outputs
		}
	}
	if matched == "" {
		return s.repo.HoldUncertainManualBatch(ctx, tenant, group.Group)
	}
	if err := s.repo.AttachManualBatch(ctx, tenant, group.Group, matched); err != nil {
		return err
	}
	for i := range calls {
		calls[i].Status = "submitted"
	}
	return s.saveResults(ctx, tenant, calls, results)
}

func (s *ManualBatches) poll(ctx context.Context, tenant domain.TenantID, calls []store.ManualBatchCall, providerID string) error {
	results, ready, err := s.analyzer.PollManualBatch(ctx, providerID)
	if err != nil {
		return err
	}
	if !ready {
		return s.repo.TouchManualBatch(ctx, tenant, calls[0].Group)
	}
	if !matchesBatch(calls, results) {
		return fmt.Errorf("manual batch result IDs differ from submitted custom IDs")
	}
	return s.saveResults(ctx, tenant, calls, results)
}

func matchesBatch(calls []store.ManualBatchCall, results []llm.ManualBatchResult) bool {
	if len(calls) != len(results) {
		return false
	}
	ids := make(map[string]bool, len(calls))
	for _, call := range calls {
		ids[call.ID] = true
	}
	for _, result := range results {
		if !ids[result.CustomID] {
			return false
		}
		delete(ids, result.CustomID)
	}
	return len(ids) == 0
}

func (s *ManualBatches) saveResults(ctx context.Context, tenant domain.TenantID, calls []store.ManualBatchCall, results []llm.ManualBatchResult) error {
	ordered := make(map[string]llm.ManualBatchResult, len(results))
	for _, result := range results {
		ordered[result.CustomID] = result
	}
	for _, call := range calls {
		if call.Status == "submitted" {
			if err := s.repo.StoreManualBatchResult(ctx, tenant, call, ordered[call.ID]); err != nil {
				return err
			}
		}
	}
	return nil
}
