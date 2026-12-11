package app

import (
	"context"

	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/store"
)

// StartFromField starts the same diagnosis as the API from a typed browser symptom.
func (d *Diagnosis) StartFromField(ctx context.Context, actor auth.Principal, id domain.SessionID, jobID domain.JobID, symptom string) (domain.SessionID, error) {
	change, err := d.Start(ctx, actor, store.StartSession{ID: id, JobID: jobID, Symptom: symptom, Source: "typed"})
	return change.ID, err
}
