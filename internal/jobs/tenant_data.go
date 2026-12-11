package jobs

import (
	"context"
	"errors"
	"time"

	"github.com/nyashahama/ductdelta-app/internal/app"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/riverqueue/river"
)

type expireExports struct{}

func (expireExports) Kind() string { return "expire_exports" }

func RegisterTenantDataWorkers(workers *river.Workers, service *app.TenantDataWorker) ([]*river.PeriodicJob, error) {
	var schedules []*river.PeriodicJob
	err := errors.Join(
		addLibraryWorker(workers, 15*time.Minute, func(ctx context.Context, j *river.Job[domain.ImportJob]) error {
			err := service.RunImport(ctx, j.Args, j.Attempt >= j.MaxAttempts)
			if errors.Is(err, app.ErrInvalidImportFile) {
				return river.JobCancel(err)
			}
			return snoozeStoragePressure(err)
		}),
		addLibraryWorker(workers, 30*time.Minute, func(ctx context.Context, j *river.Job[domain.ExportJob]) error {
			return service.RunExport(ctx, j.Args, j.Attempt >= j.MaxAttempts)
		}),
		addScheduled(workers, &schedules, expireExports{}, calendarSchedule{-1, 25, -1}, 5*time.Minute, service.ExpireExports),
	)
	return schedules, err
}
