package blob

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"io"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"

	"github.com/nyashahama/ductdelta-app/internal/domain"
)

func TestOriginalArchiveConditionalWriteAndReadBack(t *testing.T) {
	data := []byte("synthetic immutable original")
	digest := sha256.Sum256(data)
	tenant := "0190a000-0000-7000-8000-00000000000a"
	ctx := t.Context()
	request := domain.SourceArchive{
		ID: "0190a000-0000-7000-8000-00000000000b", Tenant: tenant,
		Key:  "t/" + tenant + "/uploads/0190a000-0000-7000-8000-00000000000c",
		Kind: "manual", ContentType: "application/pdf", Bytes: int64(len(data)), SHA256: digest[:],
		RequestedAt: time.Date(2026, 6, 1, 12, 0, 0, 0, time.UTC),
	}
	primary := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet || r.URL.Path != "/primary/"+request.Key {
			t.Errorf("primary operation = %s %s", r.Method, r.URL.Path)
			w.WriteHeader(http.StatusForbidden)
			return
		}
		_, _ = w.Write(data)
	}))
	defer primary.Close()
	var mu sync.Mutex
	var archived []byte
	var putCount int
	wantKey := "/offsite/originals/" + request.Key + "/" + hex.EncodeToString(digest[:]) + "/20260601T120000Z-" + request.ID
	destination := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		if r.URL.Path != wantKey {
			t.Errorf("archive key = %s, want %s", r.URL.Path, wantKey)
			w.WriteHeader(http.StatusForbidden)
			return
		}
		switch r.Method {
		case http.MethodGet:
			if archived == nil {
				w.WriteHeader(http.StatusNotFound)
				return
			}
			_, _ = w.Write(archived)
		case http.MethodPut:
			if r.Header.Get("If-None-Match") != "*" {
				t.Error("archive PUT was not create-only")
			}
			if r.Header.Get("X-Amz-Meta-Sha256") != hex.EncodeToString(digest[:]) {
				t.Error("archive PUT did not record the original SHA-256")
			}
			putCount++
			if archived != nil {
				w.WriteHeader(http.StatusPreconditionFailed)
				return
			}
			archived, _ = io.ReadAll(r.Body)
			w.WriteHeader(http.StatusInternalServerError) // committed, response ambiguous
		default:
			w.WriteHeader(http.StatusForbidden)
		}
	}))
	defer destination.Close()
	operator, err := NewOriginalArchiver(S3Config{Endpoint: primary.URL, Bucket: "primary", AccessKey: "source", SecretKey: "read-only"},
		S3Config{Endpoint: destination.URL, Bucket: "offsite", AccessKey: "backup", SecretKey: "create-and-read"}, nil)
	if err != nil {
		t.Fatal(err)
	}
	changed := request
	otherDigest := sha256.Sum256([]byte("different original"))
	changed.SHA256 = otherDigest[:]
	if _, err := operator.Copy(ctx, changed); err == nil {
		t.Fatal("copy accepted a primary digest mismatch")
	}
	crossTenant := request
	crossTenant.Tenant = "0190a000-0000-7000-8000-000000000010"
	if _, err := operator.Copy(ctx, crossTenant); err == nil {
		t.Fatal("copy accepted an upload key outside its tenant")
	}
	for range 2 {
		receipt, err := operator.Copy(ctx, request)
		if err != nil || receipt.SHA256 != digest || receipt.Destination != destination.URL+wantKey {
			t.Fatalf("verified copy = %+v, %v", receipt, err)
		}
	}
	mu.Lock()
	if !bytes.Equal(data, archived) || putCount != 1 {
		t.Errorf("destination written %d times, contents = %q", putCount, archived)
	}
	archived = bytes.Repeat([]byte("x"), len(data))
	mu.Unlock()
	if _, err := operator.Copy(ctx, request); err == nil {
		t.Fatal("corrupt preexisting destination received a receipt")
	}
	mu.Lock()
	defer mu.Unlock()
	if putCount != 1 {
		t.Errorf("corrupt immutable destination was overwritten, PUT count = %d", putCount)
	}
}

func TestOriginalArchiveRejectsSameR2Account(t *testing.T) {
	_, err := NewOriginalArchiver(
		S3Config{Endpoint: "https://source.r2.cloudflarestorage.com", Bucket: "primary", AccessKey: "src", SecretKey: "read"},
		S3Config{Endpoint: "https://source.eu.r2.cloudflarestorage.com", Bucket: "offsite", AccessKey: "dest", SecretKey: "write"}, nil)
	if err == nil {
		t.Fatal("accepted a backup bucket in the primary account")
	}
}
