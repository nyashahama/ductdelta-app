package app

import (
	"context"
	"errors"
	"log/slog"
	"sync"
	"time"

	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/brain"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/llm"
	"github.com/nyashahama/ductdelta-app/internal/observe"
	"github.com/nyashahama/ductdelta-app/internal/providers/voice"
	"github.com/nyashahama/ductdelta-app/internal/store"
)

type DiagnosisStart = store.StartSession
type DiagnosisSession = store.StoredSession
type DiagnosisChange = store.SessionChange
type DiagnosisNotice = store.Notice

type Diagnosis struct {
	repo        *store.Sessions
	engine      *brain.Engine
	root        context.Context
	log         *slog.Logger
	slots       chan struct{}
	workers     sync.WaitGroup
	tenantLimit int
	speech      voice.Transcriber
	media       UploadMediaVerifier
	syncMedia   syncMediaChecks
	transcripts speechAttempts
}

func NewDiagnosis(repo *store.Sessions, engine *brain.Engine, root context.Context, log *slog.Logger, media ...UploadMediaVerifier) *Diagnosis {
	return NewDiagnosisWithTenantLimit(repo, engine, root, log, 20, media...)
}
func NewDiagnosisWithTenantLimit(repo *store.Sessions, engine *brain.Engine, root context.Context, log *slog.Logger, tenantLimit int, media ...UploadMediaVerifier) *Diagnosis {
	if log == nil {
		log = slog.Default()
	}
	return &Diagnosis{repo: repo, engine: engine, root: root, log: log, slots: make(chan struct{}, 12),
		tenantLimit: tenantLimit, media: firstMediaVerifier(media)}
}

func (d *Diagnosis) Start(ctx context.Context, p auth.Principal, req store.StartSession) (store.SessionChange, error) {
	if err := validateStart(&req); err != nil {
		return store.SessionChange{}, err
	}
	result, err := applyWithVerifiedMedia(ctx, d.media, p, func() (store.SessionChange, error) {
		return d.repo.Start(ctx, p, req)
	})
	if err == nil {
		d.scheduleStep(ctx, p.TenantID, result.ID, result.Lease)
	}
	return result, err
}
func (d *Diagnosis) Append(ctx context.Context, p auth.Principal, id domain.SessionID, event domain.Event) (store.SessionChange, error) {
	if event.Kind == domain.EventAudio {
		return d.appendAudio(ctx, p, id, event)
	}
	result, err := d.recordEvent(ctx, p, id, event)
	if err == nil {
		d.scheduleStep(ctx, p.TenantID, result.ID, result.Lease)
	}
	return result, err
}

// RecordSyncAudio stores a clip with the other queued writes. Append retries the
// resulting event ID to perform transcription outside the batch transaction.
func (d *Diagnosis) RecordSyncAudio(ctx context.Context, p auth.Principal, id domain.SessionID, event domain.Event) (store.SessionChange, error) {
	if event.Kind != domain.EventAudio {
		return store.SessionChange{}, domain.ErrInvalidTransition
	}
	return d.recordEvent(ctx, p, id, event)
}

func (d *Diagnosis) recordEvent(ctx context.Context, p auth.Principal, id domain.SessionID, event domain.Event) (store.SessionChange, error) {
	if err := validateTechEvent(event); err != nil {
		return store.SessionChange{}, err
	}
	return applyWithVerifiedMedia(ctx, d.media, p, func() (store.SessionChange, error) {
		return d.repo.Append(ctx, p, id, event)
	})
}
func (d *Diagnosis) Get(ctx context.Context, p auth.Principal, id domain.SessionID) (store.StoredSession, error) {
	session, err := d.repo.Get(ctx, p, id)
	if err != nil {
		return session, err
	}
	return FieldSession(session)
}

// FieldSession keeps the current position consistent with the projected log.
// In older visits a safety report could leave a proposal, error or pending
// step active. Even a replayed mutation receipt must show the hold instead.
func FieldSession(session DiagnosisSession) (DiagnosisSession, error) {
	var err error
	session.Events, err = domain.FieldEvents(session.Events)
	if err != nil || session.Status == domain.SessionClosed || session.Status == domain.SessionAbandoned || domain.UnsafeFrom(session.Events) == 0 {
		return session, err
	}
	for i := len(session.Events) - 1; i >= 0; i-- {
		if event := session.Events[i]; event.Kind == domain.EventStepCard {
			session.State.Awaiting = &domain.Awaiting{CardSeq: event.Seq, Kind: domain.StepAsk}
			session.State.Conclusion, session.State.LastError = nil, nil
			session.Status, session.State.Status, session.Pending = domain.SessionActive, domain.SessionActive, false
			break
		}
	}
	return session, err
}
func (d *Diagnosis) Replay(ctx context.Context, p auth.Principal, id domain.SessionID, after int64) ([]domain.Event, error) {
	return d.repo.Replay(ctx, p, id, after)
}
func (d *Diagnosis) Recover(ctx context.Context, tenant domain.TenantID, id domain.SessionID) error {
	select {
	case d.slots <- struct{}{}:
	default:
		return nil // A future sweep retries expired work.
	}
	lease, err := d.repo.Claim(ctx, tenant, id)
	if err != nil || lease == nil {
		<-d.slots
		return err
	}
	d.run(tenant, id, *lease)
	return nil
}

func (d *Diagnosis) launch(tenant domain.TenantID, id domain.SessionID, lease *domain.StepLease) {
	if lease == nil {
		return
	}
	select {
	case d.slots <- struct{}{}:
		d.run(tenant, id, *lease)
	default:
		// Never start unbounded work. The lease expires and the sweeper claims it.
	}
}

func (d *Diagnosis) run(tenant domain.TenantID, id domain.SessionID, lease domain.StepLease) {
	d.workers.Go(func() {
		defer func() { <-d.slots }()
		ctx, cancel := context.WithTimeout(d.root, 2*time.Minute)
		defer cancel()
		if err := d.generate(ctx, tenant, id, lease); err != nil && ctx.Err() == nil {
			d.log.Error("diagnosis generation failed", "session_id", id, "error", err)
		}
	})
}

// Wait joins accepted media checks, transcriptions and diagnostic generations.
func (d *Diagnosis) Wait() { d.workers.Wait() }

func (d *Diagnosis) generate(ctx context.Context, tenant domain.TenantID, id domain.SessionID, lease domain.StepLease) error {
	if err := d.repo.AdmitStep(ctx, tenant, id, lease, d.tenantLimit); err != nil {
		switch {
		case errors.Is(err, domain.ErrInvalidTransition):
			return nil
		case errors.Is(err, store.ErrTenantStepLimit):
			_ = d.repo.StepProgress(ctx, id, "waiting")
			return d.repo.DelayStep(ctx, tenant, id, lease)
		default:
			return err
		}
	}
	started := time.Now()
	outcome := "error"
	defer func() { observe.Step(outcome, time.Since(started)) }()
	defer func() {
		cleanup, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		defer cancel()
		if err := d.repo.LeaveStep(cleanup, tenant, id, lease); err != nil {
			d.log.Error("release diagnostic slot", "session_id", id, "error", err)
		}
	}()

	generation, err := d.repo.Generation(ctx, tenant, id, lease)
	if errors.Is(err, domain.ErrInvalidTransition) {
		return nil
	}
	if err != nil {
		return err
	}
	// An older server may have queued another check for a safety report.
	if domain.UnsafeFrom(generation.Events) != 0 {
		stop := domain.TechnicianStop()
		_, err := d.repo.Publish(ctx, tenant, id, lease, domain.StepCardPayload{
			Card: stop.StepCard, Validation: stop.CardValidation, StepNumber: generation.StepCount + 1,
			SourcesSeen: []string{}, LLMCallIDs: []string{},
		})
		return err
	}
	if d.engine == nil {
		return d.repo.Fail(ctx, tenant, id, lease, "brain_unavailable", "Diagnostic assistance is unavailable. Try again or close the job without assistance.")
	}
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	go d.heartbeat(ctx, cancel, tenant, id, lease)
	budget := d.repo.ModelBudget()
	var reservation store.CallReservation
	input := brain.Input{
		Tenant: tenant, StartedBy: generation.StartedBy, Events: generation.Events,
		Context: brain.Context{JobID: generation.JobID, AssetID: generation.AssetID, EquipmentModelID: generation.ModelID,
			PromptContext: generation.PromptContext},
		Progress: func(stage string) { _ = d.repo.StepProgress(ctx, id, stage) },
		BeforeCall: func(ctx context.Context) error {
			held, err := d.repo.Heartbeat(ctx, tenant, id, lease)
			if err != nil {
				return err
			}
			if !held {
				return domain.ErrInvalidTransition
			}
			reservation, err = budget.Reserve(ctx, tenant, &id, "step", llm.StepCallMaximumUSD)
			return err
		},
		RecordCall: func(ctx context.Context, u llm.TurnUsage) (string, error) {
			record, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
			defer cancel()
			return budget.Settle(record, reservation, u)
		},
	}
	step, err := d.engine.NextStep(ctx, input)
	if ctx.Err() != nil {
		return ctx.Err()
	}
	switch {
	case errors.Is(err, store.ErrBrainBudget):
		return d.repo.Fail(ctx, tenant, id, lease, "budget_exceeded", "This tenant reached its diagnostic budget. Continue without assistance.")
	case errors.Is(err, brain.ErrToolLimit):
		return d.repo.Fail(ctx, tenant, id, lease, "invalid_card", "The assistant could not finish this step. Try again or escalate to your lead.")
	case err != nil:
		return d.repo.Fail(ctx, tenant, id, lease, "brain_unavailable", "Diagnostic assistance is unavailable. Try again or close the job without assistance.")
	}
	won, err := d.repo.Publish(ctx, tenant, id, lease, domain.StepCardPayload{
		Card: step.Card.StepCard, StepNumber: generation.StepCount + 1, SourcesSeen: step.SourcesSeen, SourceRefs: step.SourceRefs,
		LLMCallIDs: step.LLMCallIDs, Validation: step.Card.CardValidation,
	})
	if err == nil {
		switch {
		case !won:
			outcome = "superseded"
		case step.Card.Escalation:
			outcome = "escalated"
		default:
			outcome = "card"
		}
	}
	return err
}

func (d *Diagnosis) heartbeat(ctx context.Context, cancel context.CancelFunc, tenant domain.TenantID, id domain.SessionID, lease domain.StepLease) {
	ticker := time.NewTicker(20 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			ok, err := d.repo.Heartbeat(ctx, tenant, id, lease)
			if err != nil || !ok {
				cancel()
				return
			}
		}
	}
}

// Sweep processes bounded background session work under tenant-scoped guards.
func (d *Diagnosis) Sweep(ctx context.Context, idle bool) error {
	work, err := d.repo.SweepCandidates(ctx, idle)
	if err != nil {
		return err
	}
	for _, item := range work {
		var next error
		if idle {
			next = d.repo.AbandonIdle(ctx, item.TenantID, item.SessionID)
		} else {
			next = d.Recover(ctx, item.TenantID, item.SessionID)
		}
		if next != nil && !errors.Is(next, domain.ErrNotFound) {
			err = errors.Join(err, next)
		}
	}
	return err
}
