package jobs

import (
	"context"
	"errors"
	"github.com/nyashahama/ductdelta-app/internal/app"
	"github.com/riverqueue/river"
	"time"
)

type calendarSchedule struct{ hour, minute, weekday int }

func (s calendarSchedule) Next(after time.Time) time.Time {
	now := after.UTC()
	hour := s.hour
	if hour < 0 {
		hour = now.Hour()
	}
	next := time.Date(now.Year(), now.Month(), now.Day(), hour, s.minute, 0, 0, time.UTC)
	if s.hour < 0 {
		if !next.After(now) {
			next = next.Add(time.Hour)
		}
		return next
	}
	if !next.After(now) {
		next = next.AddDate(0, 0, 1)
	}
	if s.weekday >= 0 {
		next = next.AddDate(0, 0, (7+s.weekday-int(next.Weekday()))%7)
	}
	return next
}

type sweepUploads struct{}

func (sweepUploads) Kind() string { return "sweep_unreferenced_uploads" }

type cleanupAudio struct{}

func (cleanupAudio) Kind() string { return "cleanup_audio_blobs" }

type cleanupAuth struct{}

func (cleanupAuth) Kind() string { return "cleanup_auth" }

type anonymizeUsers struct{}

func (anonymizeUsers) Kind() string { return "anonymize_deactivated_users" }

type purgeLogs struct{}

func (purgeLogs) Kind() string { return "purge_old_logs" }

type scheduledWorker[T river.JobArgs] struct {
	river.WorkerDefaults[T]
	work    func(context.Context) error
	timeout time.Duration
}

func (w *scheduledWorker[T]) Work(ctx context.Context, _ *river.Job[T]) error { return w.work(ctx) }
func (w *scheduledWorker[T]) Timeout(*river.Job[T]) time.Duration             { return w.timeout }

func addScheduled[T river.JobArgs](workers *river.Workers, schedules *[]*river.PeriodicJob, args T, schedule calendarSchedule, timeout time.Duration, work func(context.Context) error) error {
	if err := river.AddWorkerSafely(workers, &scheduledWorker[T]{work: work, timeout: timeout}); err != nil {
		return err
	}
	*schedules = append(*schedules, river.NewPeriodicJob(schedule, func() (river.JobArgs, *river.InsertOpts) {
		return args, &river.InsertOpts{Queue: "maintenance", MaxAttempts: 3}
	}, nil))
	return nil
}
func RegisterRetention(workers *river.Workers, service *app.Retention) ([]*river.PeriodicJob, error) {
	var schedules []*river.PeriodicJob
	err := errors.Join(
		addScheduled(workers, &schedules, sweepUploads{}, calendarSchedule{-1, 15, -1}, 5*time.Minute, func(ctx context.Context) error { return service.SweepUploads(ctx, false) }),
		addScheduled(workers, &schedules, cleanupAuth{}, calendarSchedule{3, 0, -1}, 5*time.Minute, service.CleanupAuth),
		addScheduled(workers, &schedules, cleanupAudio{}, calendarSchedule{3, 15, -1}, 10*time.Minute, func(ctx context.Context) error { return service.SweepUploads(ctx, true) }),
		addScheduled(workers, &schedules, anonymizeUsers{}, calendarSchedule{3, 30, -1}, 5*time.Minute, service.AnonymizeUsers),
		addScheduled(workers, &schedules, purgeLogs{}, calendarSchedule{4, 30, 0}, 10*time.Minute, service.PurgeLogs),
	)
	return schedules, err
}
