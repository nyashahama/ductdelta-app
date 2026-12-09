package app

import (
	"context"
	"errors"
	"sync"
	"time"

	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/store"
)

const (
	syncMediaWorkers   = 2
	syncMediaCacheSize = 256
	syncMediaTimeout   = 30 * time.Second
	syncMediaRetention = 5 * time.Minute
)

var errSyncMediaRequired = errors.New("sync needs media verification")

type syncMediaKey struct{}

type syncMediaAttempt struct {
	actor   auth.Principal
	checked map[store.UnverifiedUpload]error
	needed  *syncMediaRequest
}

type syncMediaRequest struct {
	slot     store.UnverifiedUpload
	verifier UploadMediaVerifier
}

func (a *syncMediaAttempt) require(p auth.Principal, verifier UploadMediaVerifier, slot store.UnverifiedUpload) error {
	if p.TenantID != a.actor.TenantID || p.UserID != a.actor.UserID || p.Role != a.actor.Role {
		return domain.ErrForbidden
	}
	if err, checked := a.checked[slot]; checked {
		if err == nil {
			return mediaUnavailable()
		}
		return err
	}
	a.needed = &syncMediaRequest{slot: slot, verifier: verifier}
	return errSyncMediaRequired
}

type syncMediaIdentity struct {
	tenant domain.TenantID
	user   domain.UserID
	role   auth.Role
	slot   store.UnverifiedUpload
}

type syncMediaCheck struct {
	done    chan struct{}
	err     error
	expires time.Time
}

type syncMediaChecks struct {
	mu       sync.Mutex
	active   int
	byUpload map[syncMediaIdentity]*syncMediaCheck
}

// prepareSyncMedia is called after the group transaction is closed. The request
// may stop waiting while the bounded service-owned verification finishes.
func (d *Diagnosis) prepareSyncMedia(ctx context.Context, p auth.Principal, request syncMediaRequest) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	key := syncMediaIdentity{tenant: p.TenantID, user: p.UserID, role: p.Role, slot: request.slot}
	job := d.syncMediaCheck(key, p, request)
	if job == nil {
		return mediaUnavailable()
	}
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-job.done:
		return job.err
	}
}

func (d *Diagnosis) syncMediaCheck(key syncMediaIdentity, p auth.Principal, request syncMediaRequest) *syncMediaCheck {
	checks := &d.syncMedia
	checks.mu.Lock()
	defer checks.mu.Unlock()
	now := time.Now()
	var oldestKey syncMediaIdentity
	var oldest *syncMediaCheck
	for k, job := range checks.byUpload {
		if job.expires.IsZero() {
			continue
		}
		if !now.Before(job.expires) {
			delete(checks.byUpload, k)
		} else if oldest == nil || job.expires.Before(oldest.expires) {
			oldestKey, oldest = k, job
		}
	}
	if job := checks.byUpload[key]; job != nil {
		return job
	}
	if checks.active >= syncMediaWorkers || d.root.Err() != nil {
		return nil
	}
	if len(checks.byUpload) >= syncMediaCacheSize {
		delete(checks.byUpload, oldestKey)
	}
	if checks.byUpload == nil {
		checks.byUpload = make(map[syncMediaIdentity]*syncMediaCheck)
	}
	job := &syncMediaCheck{done: make(chan struct{})}
	checks.byUpload[key] = job
	checks.active++
	d.workers.Go(func() {
		ctx, cancel := context.WithTimeout(d.root, syncMediaTimeout)
		defer cancel()
		err := verifyMedia(ctx, request.verifier, p, request.slot)
		checks.mu.Lock()
		job.err = err
		if err == nil || definitiveMediaError(err) {
			job.expires = time.Now().Add(syncMediaRetention)
		} else {
			delete(checks.byUpload, key)
		}
		checks.active--
		close(job.done)
		checks.mu.Unlock()
	})
	return job
}

func definitiveMediaError(err error) bool {
	return errors.Is(err, domain.ErrValidation) || errors.Is(err, domain.ErrBadRequest) ||
		errors.Is(err, domain.ErrTooLarge) || errors.Is(err, domain.ErrNotFound) ||
		errors.Is(err, domain.ErrForbidden) || errors.Is(err, domain.ErrInvalidTransition)
}
