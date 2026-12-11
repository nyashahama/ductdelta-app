package domain

import "time"

type EmailDeliveryState string

const (
	EmailDispatch   EmailDeliveryState = "dispatch"
	EmailInFlight   EmailDeliveryState = "sending"
	EmailAccepted   EmailDeliveryState = "accepted"
	EmailHeld       EmailDeliveryState = "held"
	EmailSafeRetry  EmailDeliveryState = "safe_retry"
	EmailDedupRetry EmailDeliveryState = "dedup_retry"
	EmailRejected   EmailDeliveryState = "rejected"
)

type EmailDeliveryClaim struct {
	State            EmailDeliveryState
	Token            AttemptID
	PriorUncertainty bool
}

type EmailDeliveryReport struct {
	Reference    string             `json:"reference"`
	Provider     string             `json:"provider"`
	State        EmailDeliveryState `json:"state"`
	MessageID    *string            `json:"message_id"`
	UpdatedAt    time.Time          `json:"updated_at"`
	ReconciledAt *time.Time         `json:"reconciled_at"`
}
