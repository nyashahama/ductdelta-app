package jobs

import (
	"context"
	"errors"
	"time"

	"github.com/nyashahama/ductdelta-app/internal/app"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/store"
	"github.com/riverqueue/river"
)

type SweepSteps struct{}

func (SweepSteps) Kind() string { return "sweep_pending_steps" }

type SweepIdleSessions struct{}

func (SweepIdleSessions) Kind() string { return "abandon_idle_sessions" }

type stepSweepWorker struct {
	river.WorkerDefaults[SweepSteps]
	repo      *store.Sessions
	diagnosis *app.Diagnosis
}

func (*stepSweepWorker) Timeout(*river.Job[SweepSteps]) time.Duration { return 2 * time.Minute }
func (w *stepSweepWorker) Work(ctx context.Context, _ *river.Job[SweepSteps]) error {
	work, err := w.repo.SweepCandidates(ctx, false)
	if err != nil {
		return err
	}
	for _, item := range work {
		if next := w.diagnosis.Recover(ctx, item.TenantID, item.SessionID); next != nil {
			err = errors.Join(err, next)
		}
	}
	return err
}

type idleSweepWorker struct {
	river.WorkerDefaults[SweepIdleSessions]
	repo *store.Sessions
}

func (*idleSweepWorker) Timeout(*river.Job[SweepIdleSessions]) time.Duration { return 2 * time.Minute }
func (w *idleSweepWorker) Work(ctx context.Context, _ *river.Job[SweepIdleSessions]) error {
	work, err := w.repo.SweepCandidates(ctx, true)
	if err != nil {
		return err
	}
	for _, item := range work {
		next := w.repo.AbandonIdle(ctx, item.TenantID, item.SessionID)
		if next != nil && !errors.Is(next, domain.ErrNotFound) {
			err = errors.Join(err, next)
		}
	}
	return err
}

type idleSessionSchedule struct{}

func (idleSessionSchedule) Next(after time.Time) time.Time {
	next := after.Truncate(time.Hour).Add(5 * time.Minute)
	if !next.After(after) {
		next = next.Add(time.Hour)
	}
	return next
}

func RegisterDiagnosisWorkers(workers *river.Workers, repo *store.Sessions, diagnosis *app.Diagnosis) ([]*river.PeriodicJob, error) {
	if err := river.AddWorkerSafely(workers, &stepSweepWorker{repo: repo, diagnosis: diagnosis}); err != nil {
		return nil, err
	}
	if err := river.AddWorkerSafely(workers, &idleSweepWorker{repo: repo}); err != nil {
		return nil, err
	}
	return []*river.PeriodicJob{
		river.NewPeriodicJob(river.PeriodicInterval(30*time.Second), func() (river.JobArgs, *river.InsertOpts) {
			return SweepSteps{}, &river.InsertOpts{Queue: "urgent", MaxAttempts: 2}
		}, nil),
		river.NewPeriodicJob(idleSessionSchedule{}, func() (river.JobArgs, *river.InsertOpts) {
			return SweepIdleSessions{}, &river.InsertOpts{Queue: "maintenance", MaxAttempts: 2}
		}, nil),
	}, nil
}
