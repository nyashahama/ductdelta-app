package jobs

import (
	"bytes"
	"context"
	"crypto/sha256"
	"errors"
	"io"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/library"
)

const maxManualBytes = 200 << 20

type manualFetch func(context.Context, string) (io.ReadCloser, error)

type manualSourceKey struct {
	tenant domain.TenantID
	key    string
	bytes  int64
	digest [sha256.Size]byte
}

type manualSourceEntry struct {
	ready chan struct{}
	file  *os.File
	err   error
	users int
	used  time.Time
}

// ManualSources shares verified PDFs between jobs in one worker process. Both
// disk use and the number of open files are bounded, including downloads.
type ManualSources struct {
	mu       sync.Mutex
	dir      string
	maxBytes int64
	maxFiles int
	bytes    int64
	closed   bool
	changed  chan struct{}
	entries  map[manualSourceKey]*manualSourceEntry
}

func NewManualSources() *ManualSources { return newManualSources("", 512<<20, 32) }

func newManualSources(dir string, maxBytes int64, maxFiles int) *ManualSources {
	return &ManualSources{dir: dir, maxBytes: maxBytes, maxFiles: maxFiles, changed: make(chan struct{}), entries: make(map[manualSourceKey]*manualSourceEntry)}
}

func (s *ManualSources) open(ctx context.Context, tenant domain.TenantID, source domain.IngestSource, fetch manualFetch) (io.ReadSeekCloser, error) {
	if tenant.IsZero() || !strings.HasPrefix(source.Key, "t/"+tenant.String()+"/") {
		return nil, domain.ErrValidation
	}
	if err := validateManualSource(source); err != nil {
		return nil, err
	}
	if source.Bytes > s.maxBytes {
		return nil, library.ErrInvalidPDF
	}
	key := manualSourceKey{tenant: tenant, key: source.Key, bytes: source.Bytes, digest: [sha256.Size]byte(source.SHA256)}
	source.SHA256 = key.digest[:]
	for {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		s.mu.Lock()
		if s.closed {
			s.mu.Unlock()
			return nil, os.ErrClosed
		}
		if entry := s.entries[key]; entry != nil {
			if entry.file != nil {
				lease := s.lease(key, entry)
				s.mu.Unlock()
				return lease, nil
			}
			s.mu.Unlock()
			select {
			case <-ctx.Done():
				return nil, ctx.Err()
			case <-entry.ready:
				if entry.err != nil {
					return nil, entry.err
				}
				continue
			}
		}
		if s.makeRoom(key.bytes) {
			entry := &manualSourceEntry{ready: make(chan struct{})}
			s.entries[key] = entry
			s.bytes += key.bytes
			s.mu.Unlock()
			return s.download(ctx, key, entry, source, fetch)
		}
		changed := s.changed
		s.mu.Unlock()
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-changed:
		}
	}
}

func (s *ManualSources) makeRoom(bytes int64) bool {
	for s.bytes+bytes > s.maxBytes || len(s.entries) >= s.maxFiles {
		var key manualSourceKey
		var oldest *manualSourceEntry
		for candidate, entry := range s.entries {
			if entry.file != nil && entry.users == 0 && (oldest == nil || entry.used.Before(oldest.used)) {
				key, oldest = candidate, entry
			}
		}
		if oldest == nil {
			return false
		}
		s.remove(key, oldest)
	}
	return true
}

func (s *ManualSources) download(ctx context.Context, key manualSourceKey, entry *manualSourceEntry, source domain.IngestSource, fetch manualFetch) (io.ReadSeekCloser, error) {
	file, err := openVerifiedManual(ctx, s.dir, source, fetch)
	s.mu.Lock()
	defer s.mu.Unlock()
	defer close(entry.ready)
	defer s.notify()
	entry.file, entry.err = file, err
	if s.closed && entry.err == nil {
		entry.err = os.ErrClosed
	}
	if entry.err != nil {
		s.remove(key, entry)
		return nil, entry.err
	}
	return s.lease(key, entry), nil
}

type manualSourceLease struct {
	*io.SectionReader
	release func()
	once    sync.Once
}

func (s *ManualSources) lease(key manualSourceKey, entry *manualSourceEntry) *manualSourceLease {
	entry.users++
	entry.used = time.Now()
	return &manualSourceLease{SectionReader: io.NewSectionReader(entry.file, 0, key.bytes), release: func() {
		s.mu.Lock()
		defer s.mu.Unlock()
		entry.users--
		if entry.users == 0 {
			if s.closed {
				s.remove(key, entry)
			}
			s.notify()
		}
	}}
}

func (l *manualSourceLease) Close() error {
	l.once.Do(l.release)
	return nil
}

func (s *ManualSources) remove(key manualSourceKey, entry *manualSourceEntry) {
	if entry.file != nil {
		_ = entry.file.Close()
	}
	delete(s.entries, key)
	s.bytes -= key.bytes
}

func (s *ManualSources) notify() {
	close(s.changed)
	s.changed = make(chan struct{})
}

func (s *ManualSources) Close() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.closed = true
	for key, entry := range s.entries {
		if entry.file != nil && entry.users == 0 {
			s.remove(key, entry)
		}
	}
	s.notify()
	return nil
}

func validateManualSource(source domain.IngestSource) error {
	if source.Bytes < 5 || source.Bytes > maxManualBytes {
		return library.ErrInvalidPDF
	}
	if len(source.SHA256) != sha256.Size {
		return errManualChanged
	}
	return nil
}

func openVerifiedManual(ctx context.Context, dir string, source domain.IngestSource, fetch manualFetch) (*os.File, error) {
	if err := validateManualSource(source); err != nil {
		return nil, err
	}
	body, err := fetch(ctx, source.Key)
	if err != nil {
		return nil, err
	}
	defer func() { _ = body.Close() }()
	writer, err := os.CreateTemp(dir, "ductdelta-manual-*.pdf")
	if err != nil {
		return nil, err
	}
	defer func() { _ = writer.Close() }()
	reader, openErr := os.Open(writer.Name())
	unlinkErr := os.Remove(writer.Name())
	if err := errors.Join(openErr, unlinkErr); err != nil {
		if reader != nil {
			_ = reader.Close()
		}
		return nil, err
	}
	// Keep an anonymous inode. Only the read-only descriptor survives verification.
	hasher := sha256.New()
	_, err = io.CopyN(io.MultiWriter(writer, hasher), body, source.Bytes)
	if errors.Is(err, io.EOF) {
		err = errManualChanged
	}
	if err == nil {
		var extra [1]byte
		n, readErr := io.ReadFull(body, extra[:])
		if n != 0 {
			err = errManualChanged
		} else if !errors.Is(readErr, io.EOF) {
			err = readErr
		}
	}
	if err == nil && !bytes.Equal(hasher.Sum(nil), source.SHA256) {
		err = errManualChanged
	}
	if err := errors.Join(err, writer.Close()); err != nil {
		_ = reader.Close()
		return nil, err
	}
	return reader, nil
}
