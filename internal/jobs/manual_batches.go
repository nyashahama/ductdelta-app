package jobs

import (
	"context"
	"fmt"
	"time"

	"github.com/nyashahama/ductdelta-app/internal/app"
	"github.com/riverqueue/river"
)

type manualBatchCycle struct{}

func (manualBatchCycle) Kind() string { return "manual_batch_cycle" }

func RegisterManualBatches(workers *river.Workers, service *app.ManualBatches) (*river.PeriodicJob, error) {
	if service == nil {
		return nil, fmt.Errorf("manual batch service is required")
	}
	if err := addLibraryWorker(workers, 2*time.Minute, func(ctx context.Context, _ *river.Job[manualBatchCycle]) error {
		return service.RunCycle(ctx)
	}); err != nil {
		return nil, err
	}
	schedule := river.NewPeriodicJob(river.PeriodicInterval(15*time.Second), func() (river.JobArgs, *river.InsertOpts) {
		return manualBatchCycle{}, &river.InsertOpts{Queue: "ingest", MaxAttempts: 3, UniqueOpts: river.UniqueOpts{
			ByPeriod: 15 * time.Second,
		}}
	}, nil)
	return schedule, nil
}
