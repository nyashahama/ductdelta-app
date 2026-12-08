package app

import (
	"context"
	"errors"
	"strings"
	"time"

	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/providers/blob"
	"github.com/nyashahama/ductdelta-app/internal/store"
)

type TenantData struct {
	repo    *store.TenantData
	objects blob.Store
}

func NewTenantData(repo *store.TenantData, objects blob.Store) *TenantData {
	return &TenantData{repo: repo, objects: objects}
}

func dataAccess(p auth.Principal) error {
	return auth.Require(p, auth.ManageTenantData, auth.Resource{TenantID: p.TenantID})
}
func (s *TenantData) available() error {
	if s == nil || s.repo == nil || s.objects == nil {
		return &domain.DegradedError{DegradedFeatures: []string{"tenant_data"}}
	}
	return nil
}

func (s *TenantData) CreateImport(ctx context.Context, p auth.Principal, in domain.ImportRequest, requestID string) (domain.ImportRecord, error) {
	if err := dataAccess(p); err != nil {
		return domain.ImportRecord{}, err
	}
	if err := s.available(); err != nil {
		return domain.ImportRecord{}, err
	}
	if !validV7(in.ID) || !strings.HasPrefix(string(in.FileKey), "t/"+p.TenantID.String()+"/uploads/") ||
		(in.Kind != "sites" && in.Kind != "assets" && in.Kind != "jobs") || (in.Mode != "dry_run" && in.Mode != "apply") {
		return domain.ImportRecord{}, domain.ErrValidation
	}
	return s.repo.CreateImport(ctx, p, in, requestID)
}
func (s *TenantData) Imports(ctx context.Context, p auth.Principal) ([]domain.ImportRecord, error) {
	if err := dataAccess(p); err != nil {
		return nil, err
	}
	if err := s.available(); err != nil {
		return nil, err
	}
	return s.repo.Imports(ctx, p.TenantID)
}
func (s *TenantData) Import(ctx context.Context, p auth.Principal, id domain.ImportID) (domain.ImportRecord, error) {
	if err := dataAccess(p); err != nil {
		return domain.ImportRecord{}, err
	}
	if err := s.available(); err != nil {
		return domain.ImportRecord{}, err
	}
	out, err := s.repo.Import(ctx, p.TenantID, id)
	if err != nil || out.ErrorReportKey == nil {
		return out, err
	}
	signed, err := s.objects.PresignGet(ctx, *out.ErrorReportKey, 10*time.Minute)
	if err != nil {
		return out, libraryObjectUnavailable()
	}
	out.ErrorReportURL = &signed
	return out, nil
}
func (s *TenantData) CreateExport(ctx context.Context, p auth.Principal, id domain.ExportID, requestID string) (domain.ExportRecord, bool, error) {
	if err := dataAccess(p); err != nil {
		return domain.ExportRecord{}, false, err
	}
	if err := s.available(); err != nil {
		return domain.ExportRecord{}, false, err
	}
	if !validV7(id) {
		return domain.ExportRecord{}, false, domain.ErrValidation
	}
	return s.repo.CreateExport(ctx, p, id, requestID)
}
func (s *TenantData) Exports(ctx context.Context, p auth.Principal, limit int, cursor *domain.ExportID) (domain.ExportList, error) {
	if err := dataAccess(p); err != nil {
		return domain.ExportList{}, err
	}
	if err := s.available(); err != nil {
		return domain.ExportList{}, err
	}
	if limit < 1 || limit > 100 {
		return domain.ExportList{}, domain.ErrBadRequest
	}
	return s.repo.Exports(ctx, p.TenantID, limit, cursor)
}
func (s *TenantData) Export(ctx context.Context, p auth.Principal, id domain.ExportID) (domain.ExportRecord, error) {
	if err := dataAccess(p); err != nil {
		return domain.ExportRecord{}, err
	}
	if err := s.available(); err != nil {
		return domain.ExportRecord{}, err
	}
	out, err := s.repo.Export(ctx, p.TenantID, id)
	if err != nil || out.Status != "ready" || out.ArchiveKey == nil || out.ExpiresAt == nil {
		return out, err
	}
	ttl := min(10*time.Minute, time.Until(*out.ExpiresAt))
	if ttl < time.Second {
		return out, nil
	}
	signed, err := s.objects.PresignGet(ctx, *out.ArchiveKey, ttl)
	if err != nil {
		return out, libraryObjectUnavailable()
	}
	out.DownloadURL = &signed
	return out, nil
}

var ErrInvalidImportFile = errors.New("invalid CSV import file")
