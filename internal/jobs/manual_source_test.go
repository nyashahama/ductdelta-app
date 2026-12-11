package jobs

import (
	"context"
	"crypto/sha256"
	"errors"
	"io"
	"os"
	"os/exec"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/nyashahama/ductdelta-app/internal/domain"
)

const (
	cacheTenantA = "0190a000-0000-7000-8000-00000000000a"
	cacheTenantB = "0190a000-0000-7000-8000-00000000000b"
	cachePDF     = "%PDF-Synthetic"
)

func cacheInput(t *testing.T, rawTenant, name, body string) (domain.TenantID, domain.IngestSource) {
	t.Helper()
	tenant, err := domain.ParseTenantID(rawTenant)
	if err != nil {
		t.Fatal(err)
	}
	digest := sha256.Sum256([]byte(body))
	return tenant, domain.IngestSource{Key: "t/" + rawTenant + "/uploads/" + name, Bytes: int64(len(body)), SHA256: digest[:]}
}

func TestManualSourceConcurrentReadsAndTenantIsolation(t *testing.T) {
	cache := newManualSources(t.TempDir(), 100, 4)
	defer func() { _ = cache.Close() }()
	ctx := t.Context()
	a, sourceA := cacheInput(t, cacheTenantA, "one", cachePDF)
	b, sourceB := cacheInput(t, cacheTenantB, "one", cachePDF)
	var gets atomic.Int32
	release := make(chan struct{})
	fetching := make(chan struct{})
	fetch := func(ctx context.Context, _ string) (io.ReadCloser, error) {
		if gets.Add(1) == 1 {
			close(fetching)
		}
		select {
		case <-release:
			return io.NopCloser(strings.NewReader(cachePDF)), nil
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
	var arrived, group sync.WaitGroup
	arrived.Add(20)
	for range 20 {
		group.Go(func() {
			arrived.Done()
			reader, err := cache.open(ctx, a, sourceA, fetch)
			if err != nil {
				t.Error(err)
				return
			}
			defer func() { _ = reader.Close() }()
			got, err := io.ReadAll(reader)
			if err != nil || string(got) != cachePDF {
				t.Errorf("independent reader = %q, %v", got, err)
			}
		})
	}
	arrived.Wait()
	select {
	case <-fetching:
	case <-time.After(2 * time.Second):
		t.Fatal("GET did not start")
	}
	close(release)
	group.Wait()
	if gets.Load() != 1 {
		t.Fatalf("concurrent source fetched %d times", gets.Load())
	}
	if reader, err := cache.open(ctx, b, sourceA, fetch); err == nil {
		_ = reader.Close()
		t.Fatal("cross-tenant source was opened")
	}
	reader, err := cache.open(ctx, b, sourceB, fetch)
	if err != nil || gets.Load() != 2 {
		t.Fatalf("different tenant reused source: %v, GETs %d", err, gets.Load())
	}
	_ = reader.Close()
}

func TestManualSourceExtentsEvictAndNeverPublishCorruption(t *testing.T) {
	ctx := t.Context()
	cache := newManualSources(t.TempDir(), int64(len(cachePDF)), 2)
	defer func() { _ = cache.Close() }()
	tenant, first := cacheInput(t, cacheTenantA, "one", cachePDF)
	_, second := cacheInput(t, cacheTenantA, "two", cachePDF)
	gets := 0
	contents := cachePDF
	fetch := func(context.Context, string) (io.ReadCloser, error) {
		gets++
		return io.NopCloser(strings.NewReader(contents)), nil
	}
	lease, err := cache.open(ctx, tenant, first, fetch)
	if err != nil {
		t.Fatal(err)
	}
	blocked, cancel := context.WithTimeout(ctx, 25*time.Millisecond)
	defer cancel()
	if _, err := cache.open(blocked, tenant, second, fetch); !errors.Is(err, context.DeadlineExceeded) || gets != 1 {
		t.Fatalf("active file could not guard disk cap: %v, GETs %d", err, gets)
	}
	if err := lease.Close(); err != nil {
		t.Fatal(err)
	}
	for _, corrupted := range []string{strings.Replace(cachePDF, "S", "s", 1), cachePDF + " ", cachePDF[:len(cachePDF)-1]} {
		contents = corrupted
		if _, err := cache.open(ctx, tenant, second, fetch); !errors.Is(err, errManualChanged) {
			t.Fatalf("corrupt object accepted: %v", err)
		}
	}
	contents = cachePDF
	for _, src := range []domain.IngestSource{second, second, first} {
		reader, err := cache.open(ctx, tenant, src, fetch)
		if err != nil {
			t.Fatal(err)
		}
		_ = reader.Close()
	}
	if gets != 6 {
		t.Fatalf("reads after byte eviction and corruption = %d, want 6", gets)
	}
}

func TestManualSourceFileLimitAndDigestSeparateRevisions(t *testing.T) {
	cache := newManualSources(t.TempDir(), 100, 1)
	defer func() { _ = cache.Close() }()
	tenant, first := cacheInput(t, cacheTenantA, "one", cachePDF)
	updated := strings.Replace(cachePDF, "S", "s", 1)
	_, revision := cacheInput(t, cacheTenantA, "one", updated)
	for _, tc := range []struct {
		source domain.IngestSource
		body   string
	}{{first, cachePDF}, {revision, updated}} {
		reader, err := cache.open(t.Context(), tenant, tc.source, func(context.Context, string) (io.ReadCloser, error) {
			return io.NopCloser(strings.NewReader(tc.body)), nil
		})
		if err != nil {
			t.Fatal(err)
		}
		got, err := io.ReadAll(reader)
		_ = reader.Close()
		if err != nil || string(got) != tc.body || len(cache.entries) != 1 {
			t.Fatalf("digest revision read %q, cache entries=%d, %v", got, len(cache.entries), err)
		}
	}
}

func TestManualSourceCrashLeavesNoFileForAnotherWorker(t *testing.T) {
	if dir := os.Getenv("DUCTDELTA_TEST_MANUAL_SOURCE_CRASH"); dir != "" {
		cache := newManualSources(dir, 100, 4)
		tenant, source := cacheInput(t, cacheTenantA, "one", cachePDF)
		_, err := cache.open(t.Context(), tenant, source, func(context.Context, string) (io.ReadCloser, error) {
			return io.NopCloser(strings.NewReader(cachePDF)), nil
		})
		if err != nil {
			t.Fatal(err)
		}
		os.Exit(37)
	}
	dir := t.TempDir()
	executable, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	// The current test binary executes a fixed test selector.
	cmd := exec.CommandContext(t.Context(), executable, "-test.run=^TestManualSourceCrashLeavesNoFileForAnotherWorker$") // #nosec G204
	cmd.Env = append(os.Environ(), "DUCTDELTA_TEST_MANUAL_SOURCE_CRASH="+dir)
	if result, err := cmd.CombinedOutput(); cmd.ProcessState == nil || cmd.ProcessState.ExitCode() != 37 {
		t.Fatalf("crash fixture failed: %v, %s", err, result)
	}
	entries, err := os.ReadDir(dir)
	if err != nil || len(entries) != 0 {
		t.Fatalf("crashed worker left files: %v, %v", entries, err)
	}
	cache := newManualSources(dir, 100, 4)
	defer func() { _ = cache.Close() }()
	tenant, source := cacheInput(t, cacheTenantA, "one", cachePDF)
	called := false
	reader, err := cache.open(t.Context(), tenant, source, func(context.Context, string) (io.ReadCloser, error) {
		called = true
		return io.NopCloser(strings.NewReader(cachePDF)), nil
	})
	if err != nil || !called {
		t.Fatalf("new process did not obtain source from storage: %v", err)
	}
	_ = reader.Close()
}
