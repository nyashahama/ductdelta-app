package domain

import (
	"encoding/json"
	"time"
)

type EventKind string

const (
	EventSymptom            EventKind = "symptom"
	EventPhoto              EventKind = "photo"
	EventAudio              EventKind = "audio"
	EventTranscript         EventKind = "transcript"
	EventReading            EventKind = "reading"
	EventAnswer             EventKind = "answer"
	EventSkip               EventKind = "skip"
	EventCorrection         EventKind = "correction"
	EventFeedback           EventKind = "feedback"
	EventNote               EventKind = "note"
	EventStepCard           EventKind = "step_card"
	EventSupersededCard     EventKind = "superseded_card"
	EventConclusionAccepted EventKind = "conclusion_accepted"
	EventConclusionRejected EventKind = "conclusion_rejected"
	EventError              EventKind = "error"
	EventAbandoned          EventKind = "abandoned"
	EventResumed            EventKind = "resumed"
)

type EventActor string

const (
	ActorTech   EventActor = "tech"
	ActorBrain  EventActor = "brain"
	ActorSystem EventActor = "system"
)

// Event is the log envelope. Payload stays raw until decoded by kind and version.
type Event struct {
	ID              EventID         `json:"id"`
	Seq             int64           `json:"seq"`
	Actor           EventActor      `json:"actor"`
	ActorUserID     *UserID         `json:"actor_user_id,omitempty"`
	Kind            EventKind       `json:"kind"`
	Payload         json.RawMessage `json:"payload"`
	ClientCreatedAt *time.Time      `json:"client_created_at,omitempty"`
	CreatedAt       time.Time       `json:"created_at"`
}

type PayloadVersion struct {
	V int `json:"v"`
}

type SymptomPayload struct {
	PayloadVersion
	Text      string      `json:"text"`
	Source    string      `json:"source"`
	AudioKey  UploadKey   `json:"audio_key,omitempty"`
	PhotoKeys []UploadKey `json:"photo_keys"`
}

type PhotoPayload struct {
	PayloadVersion
	Key        UploadKey `json:"key"`
	ForCardSeq int64     `json:"for_card_seq,omitempty"`
	Caption    string    `json:"caption,omitempty"`
}

type AudioPayload struct {
	PayloadVersion
	Key        UploadKey `json:"key"`
	DurationMS int       `json:"duration_ms"`
	ForCardSeq int64     `json:"for_card_seq,omitempty"`
}

type TranscriptPayload struct {
	PayloadVersion
	AudioSeq   int64   `json:"audio_seq"`
	Text       string  `json:"text"`
	Confidence float64 `json:"confidence"`
	Provider   string  `json:"provider"`
}

type ReadingPayload struct {
	PayloadVersion
	ForCardSeq          int64    `json:"for_card_seq"`
	Quantity            Quantity `json:"quantity"`
	ConfirmedOutOfRange bool     `json:"confirmed_out_of_range"`
}

type AnswerPayload struct {
	PayloadVersion
	ForCardSeq int64  `json:"for_card_seq"`
	Choice     string `json:"choice,omitempty"`
	Text       string `json:"text,omitempty"`
}

type SkipPayload struct {
	PayloadVersion
	ForCardSeq int64  `json:"for_card_seq"`
	Reason     string `json:"reason"`
	Note       string `json:"note,omitempty"`
}

// CorrectionInput permits a phone to reference an answer before the server
// assigns it a sequence. The durable event always stores a CorrectionPayload.
type CorrectionInput struct {
	PayloadVersion
	CorrectsSeq      *int64          `json:"corrects_seq,omitempty"`
	CorrectsEventID  *EventID        `json:"corrects_event_id,omitempty"`
	ExpectedResultID *EventID        `json:"expected_result_id,omitempty"`
	Replacement      json.RawMessage `json:"replacement"`
}

type CorrectionPayload struct {
	PayloadVersion
	CorrectsSeq       int64           `json:"corrects_seq"`
	ExpectedResultSeq int64           `json:"expected_result_seq,omitempty"`
	Replacement       json.RawMessage `json:"replacement"`
}

type FeedbackPayload struct {
	PayloadVersion
	ForCardSeq         int64  `json:"for_card_seq"`
	Reason             string `json:"reason"`
	Note               string `json:"note,omitempty"`
	RequestAlternative bool   `json:"request_alternative"`
}

type NotePayload struct {
	PayloadVersion
	Text string `json:"text"`
}

type StepCardPayload struct {
	PayloadVersion
	Card        StepCard       `json:"card"`
	ForSeq      int64          `json:"for_seq"`
	StepNumber  int            `json:"step_number"`
	SourceRefs  []SourceRef    `json:"source_refs,omitempty"`
	SourcesSeen []string       `json:"sources_seen"`
	LLMCallIDs  []string       `json:"llm_call_ids"`
	Validation  CardValidation `json:"validation"`
}

type SupersededCardPayload struct {
	StepCardPayload
	SupersededBySeq int64 `json:"superseded_by_seq"`
}

type ConclusionPayload struct {
	PayloadVersion
	CardSeq int64  `json:"card_seq"`
	Reason  string `json:"reason,omitempty"`
}

type AbandonedPayload struct {
	PayloadVersion
	Reason string `json:"reason"`
	Note   string `json:"note,omitempty"`
}

type ErrorPayload struct {
	PayloadVersion
	ForSeq  int64  `json:"for_seq"`
	Code    string `json:"code"`
	Message string `json:"message"`
}
