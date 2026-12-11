package store

import (
	"context"

	"github.com/nyashahama/ductdelta-app/internal/domain"
)

type SessionWork struct {
	TenantID  domain.TenantID
	SessionID domain.SessionID
}

// SweepCandidates exposes only the next batch of work identifiers. Every
// caller must recheck eligibility inside its tenant-scoped transaction.
func (s *Sessions) SweepCandidates(ctx context.Context, idle bool) ([]SessionWork, error) {
	rows, err := s.pool.Query(ctx, "SELECT tenant_id::text,session_id::text FROM diagnosis_sweep_candidates($1)", idle)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var work []SessionWork
	for rows.Next() {
		var tenant, id string
		if err := rows.Scan(&tenant, &id); err != nil {
			return nil, err
		}
		tenantID, err := domain.ParseTenantID(tenant)
		if err != nil {
			return nil, err
		}
		sessionID, err := domain.ParseSessionID(id)
		if err != nil {
			return nil, err
		}
		work = append(work, SessionWork{TenantID: tenantID, SessionID: sessionID})
	}
	return work, rows.Err()
}
