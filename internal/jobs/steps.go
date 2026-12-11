package jobs

import (
	"context"
	"time"

	"github.com/nyashahama/ductdelta-app/internal/app"
	"github.com/riverqueue/river"
)

type SweepSteps struct{}

func (SweepSteps) Kind() string { return "sweep_pending_steps" }

type SweepIdleSessions struct{}

func (SweepIdleSessions) Kind() string { return "abandon_idle_sessions" }

type stepSweepWorker struct {
	river.WorkerDefaults[SweepSteps]
	diagnosis *app.Diagnosis
}

func (*stepSweepWorker) Timeout(*river.Job[SweepSteps]) time.Duration { return 2 * time.Minute }
func (w *stepSweepWorker) Work(ctx context.Context, _ *river.Job[SweepSteps]) error {
	return w.diagnosis.Sweep(ctx, false)
}

type idleSweepWorker struct {
	river.WorkerDefaults[SweepIdleSessions]
	diagnosis *app.Diagnosis
}

func (*idleSweepWorker) Timeout(*river.Job[SweepIdleSessions]) time.Duration { return 2 * time.Minute }
func (w *idleSweepWorker) Work(ctx context.Context, _ *river.Job[SweepIdleSessions]) error {
	return w.diagnosis.Sweep(ctx, true)
}

type idleSessionSchedule struct{}

func (idleSessionSchedule) Next(after time.Time) time.Time {
	next := after.Truncate(time.Hour).Add(5 * time.Minute)
	if !next.After(after) {
		next = next.Add(time.Hour)
	}
	return next
}

func RegisterDiagnosisWorkers(workers *river.Workers, diagnosis *app.Diagnosis) ([]*river.PeriodicJob, error) {
	if err := river.AddWorkerSafely(workers, &stepSweepWorker{diagnosis: diagnosis}); err != nil {
		return nil, err
	}
	if err := river.AddWorkerSafely(workers, &idleSweepWorker{diagnosis: diagnosis}); err != nil {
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
