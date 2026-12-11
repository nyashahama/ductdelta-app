package jobs

import (
	"context"
	"time"

	"github.com/nyashahama/ductdelta-app/internal/app"
	"github.com/riverqueue/river"
)

type LabelOutcomes struct{}

func (LabelOutcomes) Kind() string { return "label_outcomes" }

type labelWorker struct {
	river.WorkerDefaults[LabelOutcomes]
	labeller *app.OutcomeLabeller
}

func (*labelWorker) Timeout(*river.Job[LabelOutcomes]) time.Duration { return 2 * time.Minute }
func (w *labelWorker) Work(ctx context.Context, _ *river.Job[LabelOutcomes]) error {
	return w.labeller.Run(ctx)
}

// Tenant-local date checks in the repository ensure a checked fix is not
// rescanned before the next local day. Hourly dispatch tracks every time zone.
func RegisterOutcomeLabeller(workers *river.Workers, labeller *app.OutcomeLabeller) (*river.PeriodicJob, error) {
	if err := river.AddWorkerSafely(workers, &labelWorker{labeller: labeller}); err != nil {
		return nil, err
	}
	return river.NewPeriodicJob(river.PeriodicInterval(time.Hour), func() (river.JobArgs, *river.InsertOpts) {
		return LabelOutcomes{}, &river.InsertOpts{Queue: "maintenance", MaxAttempts: 3}
	}, nil), nil
}
