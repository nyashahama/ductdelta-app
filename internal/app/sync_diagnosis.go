package app

import (
	"context"
	"errors"
	"time"

	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/store"
)

type syncStepsKey struct{}

type syncSteps map[domain.SessionID]domain.StepLease

// SyncBatch commits queued diagnostic writes before scheduling their newest
// generation. Its deadline leaves time to return a result within the mobile
// mutation budget in design/08.
func (d *Diagnosis) SyncBatch(ctx context.Context, p auth.Principal, apply func(context.Context) error) error {
	ctx, cancel := context.WithTimeout(ctx, 14*time.Second)
	defer cancel()
	media := &syncMediaAttempt{actor: p, checked: make(map[store.UnverifiedUpload]error)}
	ctx = context.WithValue(ctx, syncMediaKey{}, media)
	for {
		media.needed = nil
		steps := make(syncSteps)
		err := d.repo.SyncBatch(ctx, p.TenantID, func(ctx context.Context) error {
			if err := apply(context.WithValue(ctx, syncStepsKey{}, steps)); err != nil {
				return err
			}
			for id, lease := range steps {
				// The original lease was assigned before the remaining sync items ran.
				held, err := d.repo.Heartbeat(ctx, p.TenantID, id, lease)
				if err != nil {
					return err
				}
				if !held {
					delete(steps, id)
				}
			}
			return ctx.Err()
		})
		if errors.Is(err, errSyncMediaRequired) && media.needed != nil {
			needed := *media.needed
			err := d.prepareSyncMedia(ctx, p, needed)
			if err != nil && !definitiveMediaError(err) {
				if ctx.Err() != nil {
					return ctx.Err()
				}
				return mediaUnavailable()
			}
			media.checked[needed.slot] = err
			continue
		}
		if err != nil {
			return err
		}
		for id, lease := range steps {
			d.launch(p.TenantID, id, &lease)
		}
		return nil
	}
}

// SyncItem only keeps generation requests from successful item savepoints.
func SyncItem(ctx context.Context, apply func(context.Context) error) error {
	steps, ok := ctx.Value(syncStepsKey{}).(syncSteps)
	if !ok {
		return apply(ctx)
	}
	item := make(syncSteps)
	err := store.SyncItem(ctx, func(ctx context.Context) error {
		err := apply(context.WithValue(ctx, syncStepsKey{}, item))
		media, _ := ctx.Value(syncMediaKey{}).(*syncMediaAttempt)
		if media != nil && media.needed != nil {
			return errSyncMediaRequired
		}
		return err
	})
	if err == nil {
		for id, lease := range item {
			steps[id] = lease
		}
	}
	return err
}

func (d *Diagnosis) scheduleStep(ctx context.Context, tenant domain.TenantID, id domain.SessionID, lease *domain.StepLease) {
	if lease == nil {
		return
	}
	if steps, ok := ctx.Value(syncStepsKey{}).(syncSteps); ok {
		steps[id] = *lease
		return
	}
	d.launch(tenant, id, lease)
}
