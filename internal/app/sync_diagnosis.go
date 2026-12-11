package app

import (
	"context"

	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/store"
)

type syncStepsKey struct{}

type syncSteps map[domain.SessionID]domain.StepLease

// SyncBatch commits queued diagnostic writes before scheduling their newest
// generation. The sync handler supplies one deadline for replay and verification.
func (d *Diagnosis) SyncBatch(ctx context.Context, p auth.Principal, apply func(context.Context) error) error {
	return d.syncWithMedia(ctx, p, true, func(ctx context.Context) error {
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
		if err != nil {
			return err
		}
		for id, lease := range steps {
			d.launch(p.TenantID, id, &lease)
		}
		return nil
	})
}

// SyncItem only keeps generation requests from successful item savepoints.
func SyncItem(ctx context.Context, apply func(context.Context) error) error {
	steps, ok := ctx.Value(syncStepsKey{}).(syncSteps)
	if !ok {
		return dispatchSyncItem(ctx, apply)
	}
	item := make(syncSteps)
	err := store.SyncItem(ctx, func(ctx context.Context) error {
		return dispatchSyncItem(context.WithValue(ctx, syncStepsKey{}, item), apply)
	})
	if err == nil {
		for id, lease := range item {
			steps[id] = lease
		}
	}
	return err
}

func dispatchSyncItem(ctx context.Context, apply func(context.Context) error) error {
	err := apply(ctx)
	if media, ok := ctx.Value(syncMediaKey{}).(*syncMediaAttempt); ok && media.needed != nil {
		return errSyncMediaRequired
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
