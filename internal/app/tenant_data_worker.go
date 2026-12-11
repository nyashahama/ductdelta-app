package app

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path"
	"time"

	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/library/media"
	"github.com/nyashahama/ductdelta-app/internal/providers/blob"
	"github.com/nyashahama/ductdelta-app/internal/store"
)

type TenantDataWorker struct {
	repo    *store.TenantData
	objects blob.ArchiveStore
}

func NewTenantDataWorker(repo *store.TenantData, objects blob.ArchiveStore) *TenantDataWorker {
	return &TenantDataWorker{repo: repo, objects: objects}
}

func (s *TenantDataWorker) RunExport(ctx context.Context, job domain.ExportJob, final bool) error {
	if err := s.repo.StartExport(ctx, job); err != nil {
		return err
	}
	err := s.repo.BuildExport(ctx, job, func(data store.ExportSnapshot, key string) ([]byte, error) {
		return s.streamArchive(ctx, job, data, key)
	})
	if errors.Is(err, domain.ErrNotFound) {
		return nil
	}
	if err != nil && final {
		state, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		defer cancel()
		return errors.Join(err, s.repo.FailExport(state, job, "The export could not be generated after automatic retries."))
	}
	return err
}

type exportManifest struct {
	SchemaVersion int             `json:"schema_version"`
	ExportedAt    time.Time       `json:"exported_at"`
	TenantID      domain.TenantID `json:"tenant_id"`
	TenantName    string          `json:"tenant_name"`
	TableCounts   map[string]int  `json:"table_counts"`
	FileCount     int             `json:"file_count"`
}

func (s *TenantDataWorker) streamArchive(ctx context.Context, job domain.ExportJob, data store.ExportSnapshot, key string) ([]byte, error) {
	reader, writer := io.Pipe()
	result := make(chan error, 1)
	go func() {
		err := s.objects.UploadStream(ctx, key, "application/gzip", reader)
		_ = reader.CloseWithError(err)
		result <- err
	}()
	root := "ductdelta-export-" + job.ExportID.String()
	digest := sha256.New()
	compressed := gzip.NewWriter(io.MultiWriter(writer, digest))
	archive := tar.NewWriter(compressed)
	manifest := exportManifest{SchemaVersion: 1, ExportedAt: time.Now().UTC(), TenantID: job.TenantID, TenantName: data.TenantName,
		TableCounts: make(map[string]int), FileCount: len(data.Files)}
	writeErr := s.writeExport(ctx, root, data, archive, &manifest)
	if writeErr == nil {
		writeErr = archive.Close()
	}
	if writeErr == nil {
		writeErr = compressed.Close()
	}
	_ = writer.CloseWithError(writeErr)
	if err := errors.Join(writeErr, <-result); err != nil {
		return nil, err
	}
	return digest.Sum(nil), nil
}

func (s *TenantDataWorker) writeExport(ctx context.Context, root string, data store.ExportSnapshot, archive *tar.Writer, manifest *exportManifest) error {
	for _, table := range data.TableNames() {
		count, err := writeExportTable(ctx, archive, root, table, data)
		if err != nil {
			return err
		}
		manifest.TableCounts[table] = count
	}
	for _, file := range data.Files {
		if err := s.writeExportFile(ctx, archive, path.Join(root, "files", file.Name), file); err != nil {
			return err
		}
	}
	body, err := json.MarshalIndent(manifest, "", "  ")
	if err != nil {
		return err
	}
	body = append(body, '\n')
	if err := archive.WriteHeader(&tar.Header{Name: path.Join(root, "manifest.json"), Mode: 0600, Size: int64(len(body))}); err != nil {
		return err
	}
	_, err = archive.Write(body)
	return err
}

func writeExportTable(ctx context.Context, archive *tar.Writer, root, table string, data store.ExportSnapshot) (int, error) {
	file, err := os.CreateTemp("", "ductdelta-export-table-*.ndjson")
	if err != nil {
		return 0, err
	}
	defer removeTenantDataTemp(file)
	count, err := data.WriteTable(ctx, table, file)
	if err != nil {
		return 0, err
	}
	size, err := file.Seek(0, io.SeekCurrent)
	if err != nil {
		return 0, err
	}
	if _, err := file.Seek(0, io.SeekStart); err != nil {
		return 0, err
	}
	if err := archive.WriteHeader(&tar.Header{Name: path.Join(root, "tables", table+".ndjson"), Mode: 0600, Size: size}); err != nil {
		return 0, err
	}
	_, err = io.CopyN(archive, file, size)
	return count, err
}

func (s *TenantDataWorker) writeExportFile(ctx context.Context, archive *tar.Writer, name string, file domain.ArchiveFile) error {
	meta, err := s.objects.Head(ctx, file.Key)
	if err != nil {
		return err
	}
	if meta.Bytes != file.Bytes {
		return fmt.Errorf("export object size differs from the recorded upload")
	}
	body, err := s.objects.Get(ctx, file.Key)
	if err != nil {
		return err
	}
	defer func() { _ = body.Close() }()
	if file.Kind == "photo" || file.Kind == "audio" {
		return writeRedactedMedia(archive, name, file, body)
	}
	if err := archive.WriteHeader(&tar.Header{Name: name, Mode: 0600, Size: file.Bytes}); err != nil {
		return err
	}
	digest := sha256.New()
	if _, err := io.CopyN(io.MultiWriter(archive, digest), body, file.Bytes); err != nil {
		return err
	}
	var extra [1]byte
	if n, err := io.ReadFull(body, extra[:]); n != 0 || !errors.Is(err, io.EOF) {
		return fmt.Errorf("object changed during tenant export")
	}
	if !bytes.Equal(digest.Sum(nil), file.SHA256) {
		return fmt.Errorf("export manual digest differs from the recorded document")
	}
	return nil
}

func writeRedactedMedia(archive *tar.Writer, name string, file domain.ArchiveFile, body io.Reader) error {
	var limit int64 = media.MaxAudioBytes
	if file.Kind == "photo" {
		limit = media.MaxPhotoBytes
	}
	if file.Bytes < 1 || file.Bytes > limit {
		return fmt.Errorf("export media exceeds limits")
	}
	payload, err := io.ReadAll(io.LimitReader(body, file.Bytes+1))
	if err != nil {
		return err
	}
	if int64(len(payload)) != file.Bytes {
		return fmt.Errorf("export media size changed")
	}
	if len(file.SHA256) != 0 {
		digest := sha256.Sum256(payload)
		if !bytes.Equal(digest[:], file.SHA256) {
			return fmt.Errorf("export media digest differs from the recorded upload")
		}
	}
	if file.Kind == "photo" {
		payload, _, err = media.StripPhotoMetadata(file.ContentType, payload)
	} else {
		payload, err = media.StripAudioMetadata(file.ContentType, payload)
	}
	if err != nil {
		return fmt.Errorf("redact export media: %w", err)
	}
	if err := archive.WriteHeader(&tar.Header{Name: name, Mode: 0600, Size: int64(len(payload))}); err != nil {
		return err
	}
	_, err = archive.Write(payload)
	return err
}

func removeTenantDataTemp(file *os.File) {
	name := file.Name()
	_ = file.Close()
	_ = os.Remove(name)
}

func (s *TenantDataWorker) ExpireExports(ctx context.Context) error {
	tenants, err := s.repo.DueExportTenants(ctx)
	if err != nil {
		return err
	}
	var result error
	for _, tenant := range tenants {
		result = errors.Join(result, s.repo.ExpireExports(ctx, tenant, s.objects.Delete))
	}
	return result
}
