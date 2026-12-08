package app

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"time"

	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/providers/email"
)

var (
	ErrDeliveryHeld     = errors.New("email held for operator reconciliation")
	ErrDeliveryInFlight = errors.New("email is being sent by another worker")
	ErrDeliveryRejected = errors.New("email provider rejected the message")
)

type DeliveryLedger interface {
	Claim(context.Context, string, [32]byte, [32]byte, string, bool) (domain.EmailDeliveryClaim, error)
	Finish(context.Context, string, domain.AttemptID, domain.EmailDeliveryState, string) error
}

type MailDelivery struct {
	BaseURL       string
	Secret        []byte
	Sender        email.Sender
	Provider      string
	ProviderScope [32]byte
	Ledger        DeliveryLedger
}

func (m *MailDelivery) Deliver(ctx context.Context, job domain.EmailMessage, alreadyAttempted bool) error {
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
	reference := email.DeliveryReference(job.IdempotencyKey)
	if m.Ledger == nil || m.Provider == "" || job.IdempotencyKey == "" {
		return errors.New("email delivery requires a durable claim")
	}
	raw, err := json.Marshal(job)
	if err != nil {
		return err
	}
	claim, err := m.Ledger.Claim(ctx, reference, sha256.Sum256(raw), m.ProviderScope, m.Provider, alreadyAttempted)
	if err != nil {
		return err
	}
	switch claim.State {
	case domain.EmailAccepted:
		return nil
	case domain.EmailRejected:
		return fmt.Errorf("%w (reference %s)", ErrDeliveryRejected, reference)
	case domain.EmailInFlight:
		return fmt.Errorf("%w (reference %s)", ErrDeliveryInFlight, reference)
	case domain.EmailDispatch:
		return m.sendWithClaim(ctx, reference, claim, job, body)
	default:
		return fmt.Errorf("%w (reference %s)", ErrDeliveryHeld, reference)
	}
}

func (m *MailDelivery) sendWithClaim(ctx context.Context, reference string, claim domain.EmailDeliveryClaim,
	job domain.EmailMessage, body email.Body) error {
	var messageID string
	sendErr := ctx.Err()
	outcome := domain.EmailSafeRetry
	if sendErr == nil {
		messageID, sendErr = email.SendReceipt(ctx, m.Sender, job, body)
		outcome = deliveryOutcome(m.Provider, sendErr)
	}
	if claim.PriorUncertainty {
		switch outcome {
		case domain.EmailSafeRetry:
			// A fresh throttle says nothing about the earlier ambiguous send.
			outcome = domain.EmailDedupRetry
		case domain.EmailRejected:
			outcome = domain.EmailHeld
		}
	}

	// The provider call can exhaust the job timeout. Give its already-claimed
	// outcome its own bounded persistence window before handing back to River.
	record, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer cancel()
	if err := m.Ledger.Finish(record, reference, claim.Token, outcome, messageID); err != nil {
		return fmt.Errorf("record email provider outcome (reference %s): %w", reference, err)
	}
	switch outcome {
	case domain.EmailHeld:
		return fmt.Errorf("%w (reference %s): %v", ErrDeliveryHeld, reference, sendErr)
	case domain.EmailRejected:
		return fmt.Errorf("%w (reference %s): %v", ErrDeliveryRejected, reference, sendErr)
	default:
		return sendErr
	}
}

func deliveryOutcome(provider string, err error) domain.EmailDeliveryState {
	switch {
	case err == nil:
		return domain.EmailAccepted
	case errors.Is(err, email.ErrRetryableSend):
		return domain.EmailSafeRetry
	case errors.Is(err, email.ErrRejectedSend):
		return domain.EmailRejected
	case provider == "resend":
		return domain.EmailDedupRetry
	default:
		return domain.EmailHeld
	}
}
