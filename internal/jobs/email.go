package jobs

import (
	"context"
	"errors"
	"time"

	"github.com/nyashahama/ductdelta-app/internal/app"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/riverqueue/river"
)

type EmailWorker struct {
	river.WorkerDefaults[domain.EmailMessage]
	Delivery *app.MailDelivery
}

func (*EmailWorker) Timeout(*river.Job[domain.EmailMessage]) time.Duration { return 15 * time.Second }

func (w *EmailWorker) Work(ctx context.Context, j *river.Job[domain.EmailMessage]) error {
	age := time.Since(j.CreatedAt)
	if j.Args.Template == "sign_in_code" && age >= 10*time.Minute {
		return river.JobCancel(errors.New("sign-in code expired"))
	}
	if j.Attempt > 1 && age >= 24*time.Hour {
		return river.JobCancel(errors.New("provider deduplication period elapsed"))
	}
	err := w.Delivery.Deliver(ctx, j.Args, j.Attempt > 1)
	if errors.Is(err, app.ErrDeliveryHeld) || errors.Is(err, app.ErrDeliveryRejected) || errors.Is(err, domain.ErrIdempotencyMismatch) {
		return river.JobCancel(err)
	}
	return err
}
