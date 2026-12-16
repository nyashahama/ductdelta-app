package domain

import "time"

// LeadQuestion is a deliberate action, separate from the diagnostic event log.
type LeadQuestion struct {
	ID          LeadRequestID `json:"id"`
	RecipientID UserID        `json:"recipient_id"`
	Question    string        `json:"question"`
}

type LeadRecipient struct {
	ID   UserID `json:"id"`
	Name string `json:"name"`
	Role string `json:"role"`
}

type HelpStatus string

const (
	HelpSent         HelpStatus = "sent"
	HelpAcknowledged HelpStatus = "acknowledged"
	HelpAnswered     HelpStatus = "answered"
	HelpCancelled    HelpStatus = "cancelled"
	HelpEnded        HelpStatus = "ended"
)

type LeadRequest struct {
	LeadQuestion
	SessionID       SessionID  `json:"session_id"`
	JobID           JobID      `json:"job_id"`
	Reference       string     `json:"reference"`
	Site            string     `json:"site"`
	Equipment       string     `json:"equipment"`
	Serial          string     `json:"serial"`
	RequestedBy     UserID     `json:"requested_by"`
	RequesterName   string     `json:"requester_name"`
	RecipientName   string     `json:"recipient_name"`
	RecipientActive bool       `json:"recipient_active"`
	Status          HelpStatus `json:"status"`
	RequestedAt     time.Time  `json:"requested_at"`
	AcknowledgedAt  *time.Time `json:"acknowledged_at,omitempty"`
	AnsweredAt      *time.Time `json:"answered_at,omitempty"`
	CancelledAt     *time.Time `json:"cancelled_at,omitempty"`
	Reply           string     `json:"reply,omitempty"`
}

type VisitHelp struct {
	Active     bool            `json:"active"`
	Recipients []LeadRecipient `json:"recipients"`
	Requests   []LeadRequest   `json:"requests"`
}

type HelpAction string

const (
	AcknowledgeHelp HelpAction = "acknowledge"
	ReplyToHelp     HelpAction = "reply"
	CancelHelp      HelpAction = "cancel"
)

type LeadResponse struct {
	Action HelpAction `json:"action"`
	Reply  string     `json:"reply"`
}

func (r LeadRequest) Pending() bool {
	return r.Status == HelpSent || r.Status == HelpAcknowledged
}

// CanRequestHelp excludes completed and abandoned diagnoses.
func (s SessionStatus) CanRequestHelp() bool { return s.isOpen() }

// ApplyResponse returns false for a retry of a previously saved transition.
func (r LeadRequest) ApplyResponse(response LeadResponse) (bool, error) {
	switch response.Action {
	case AcknowledgeHelp:
		if r.AcknowledgedAt != nil {
			return false, nil
		}
	case ReplyToHelp:
		if r.AnsweredAt != nil && response.Reply == r.Reply {
			return false, nil
		}
	case CancelHelp:
		if r.CancelledAt != nil {
			return false, nil
		}
	default:
		return false, ErrBadRequest
	}
	if !r.Pending() {
		return false, ErrInvalidTransition
	}
	return true, nil
}
