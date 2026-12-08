package app

import (
	"context"
	"maps"

	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/providers/email"
)

type MailDelivery struct {
	BaseURL string
	Secret  []byte
	Sender  email.Sender
}

func (m *MailDelivery) Deliver(ctx context.Context, job domain.EmailMessage) error {
	data := job
	if job.Template == "sign_in_code" {
		code, err := auth.OpenCode(m.Secret, job.Vars["SealedCode"])
		if err != nil {
			return err
		}
		data.Vars = maps.Clone(job.Vars)
		data.Vars["Code"] = code
	}
	body, err := email.Render(m.BaseURL, data)
	if err != nil {
		return err
	}
	return m.Sender.Send(ctx, job, body)
}
