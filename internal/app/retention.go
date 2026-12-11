package app

import (
	"context"
	"errors"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/store"
)

type Retention struct {
	Repository *store.Retention
	Objects    interface {
		Delete(context.Context, string) error
	}
}

func (s *Retention) SweepUploads(ctx context.Context, audio bool) error {
	reason := "unreferenced"
	if audio {
		reason = "audio"
	}
	tenants, err := s.Repository.DueUploadTenants(ctx, reason)
	if err != nil {
		return err
	}
	if len(tenants) > 0 && s.Objects == nil {
		return domain.ErrDegraded
	}
	left := 500
	for _, tenant := range tenants {
		keys, next := s.Repository.WithdrawUploads(ctx, tenant, reason, left)
		if next != nil {
			err = errors.Join(err, next)
			continue
		}
		for _, key := range keys {
			if next := s.Objects.Delete(ctx, key); next != nil {
				err = errors.Join(err, next)
				continue
			}
			err = errors.Join(err, s.Repository.ConfirmDeletion(ctx, tenant, key, reason))
		}
		left -= len(keys)
		if left <= 0 {
			break
		}
	}
	return err
}
func (s *Retention) CleanupAuth(ctx context.Context) error { return s.Repository.CleanupAuth(ctx) }
func (s *Retention) AnonymizeUsers(ctx context.Context) error {
	return s.Repository.AnonymizeUsers(ctx)
}
func (s *Retention) PurgeLogs(ctx context.Context) error { return s.Repository.PurgeLogs(ctx) }
