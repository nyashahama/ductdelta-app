package app

import (
	"crypto/sha256"
	"sync"
	"time"

	"github.com/nyashahama/ductdelta-app/internal/domain"
)

// draftCache keeps recent validated fix drafts so reopening the confirm-fix
// page does not pay for the same draft again. Entries are keyed by tenant,
// session and a digest of the evidence sent to the model, so new findings or
// an accepted conclusion produce a fresh draft. Each process keeps its own.
type draftCache struct {
	mu      sync.Mutex
	entries map[draftKey]draftEntry
	ttl     time.Duration
	limit   int
	now     func() time.Time
}

type draftKey struct {
	tenant   domain.TenantID
	session  domain.SessionID
	evidence [sha256.Size]byte
}

type draftEntry struct {
	draft   domain.FixDraft
	expires time.Time
}

func newDraftCache() *draftCache {
	return &draftCache{entries: map[draftKey]draftEntry{}, ttl: 30 * time.Minute, limit: 2048, now: time.Now}
}

func (c *draftCache) get(key draftKey) (domain.FixDraft, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	entry, ok := c.entries[key]
	if !ok || !c.now().Before(entry.expires) {
		delete(c.entries, key)
		return domain.FixDraft{}, false
	}
	return copyDraft(entry.draft), true
}

func (c *draftCache) put(key draftKey, draft domain.FixDraft) {
	c.mu.Lock()
	defer c.mu.Unlock()
	now := c.now()
	if len(c.entries) >= c.limit {
		for k, entry := range c.entries {
			if !now.Before(entry.expires) {
				delete(c.entries, k)
			}
		}
		// Still full of live entries: drop arbitrary ones rather than grow.
		for k := range c.entries {
			if len(c.entries) < c.limit {
				break
			}
			delete(c.entries, k)
		}
	}
	c.entries[key] = draftEntry{draft: copyDraft(draft), expires: now.Add(c.ttl)}
}

func copyDraft(d domain.FixDraft) domain.FixDraft {
	d.FaultCodes = append([]string{}, d.FaultCodes...)
	d.PartsUsed = append([]domain.FixPart{}, d.PartsUsed...)
	return d
}
