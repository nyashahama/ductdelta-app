package app

import (
	"context"

	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
)

func (f *Field) Technicians(ctx context.Context, actor auth.Principal) ([]domain.TechnicianChoice, error) {
	if err := requireFieldLead(actor); err != nil {
		return nil, err
	}
	return f.repo.ListTechnicians(ctx, actor)
}
