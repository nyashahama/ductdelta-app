package domain

// EmailMessage is the durable payload of a transactional email. Sign-in codes
// are encrypted by the caller before the message enters the queue.
type EmailMessage struct {
	IdempotencyKey string            `json:"idempotency_key" river:"unique"`
	Template       string            `json:"template"`
	To             string            `json:"to"`
	Vars           map[string]string `json:"vars"`
}

func (EmailMessage) Kind() string { return "send_email" }
