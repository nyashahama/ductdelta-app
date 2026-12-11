package app

import (
	"testing"
	"time"

	"github.com/nyashahama/ductdelta-app/internal/domain"
)

func TestDraftCacheExpiresAndStaysBounded(t *testing.T) {
	now := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	c := newDraftCache()
	c.now = func() time.Time { return now }
	c.limit = 2
	key := func(b byte) draftKey { return draftKey{evidence: [32]byte{b}} }
	c.put(key(1), domain.FixDraft{FaultCodes: []string{"E1"}})
	got, ok := c.get(key(1))
	if !ok || got.FaultCodes[0] != "E1" {
		t.Fatalf("cached draft = %+v, %t", got, ok)
	}
	got.FaultCodes[0] = "changed"
	if again, _ := c.get(key(1)); again.FaultCodes[0] != "E1" {
		t.Fatal("caller mutated the cached draft")
	}
	c.put(key(2), domain.FixDraft{})
	c.put(key(3), domain.FixDraft{})
	if len(c.entries) > 2 {
		t.Fatalf("cache grew to %d entries", len(c.entries))
	}
	now = now.Add(c.ttl)
	if _, ok := c.get(key(3)); ok {
		t.Fatal("expired draft was served")
	}
}
