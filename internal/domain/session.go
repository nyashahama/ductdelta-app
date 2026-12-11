package domain

import (
	"fmt"
	"time"
)

type SessionStatus string

const (
	SessionActive    SessionStatus = "active"
	SessionConcluded SessionStatus = "concluded"
	SessionClosed    SessionStatus = "closed"
	SessionAbandoned SessionStatus = "abandoned"
)

func (s SessionStatus) isOpen() bool { return s == SessionActive || s == SessionConcluded }

func (s SessionStatus) permitsNewSession() bool {
	return s == "" || s == SessionClosed || s == SessionAbandoned
}

// StepLease identifies the generation attempt allowed to commit the next card.
type StepLease struct {
	ForSeq    int64
	AttemptID AttemptID
	Until     time.Time
}

type Session struct {
	State State
	Lease *StepLease
}

// Close prepares the closed session state for the same transaction as its fix record.
func (s Session) Close() (Session, error) { return s.finish(SessionClosed) }

// Abandon prepares the terminal session state for persistence with its event.
func (s Session) Abandon() (Session, error) { return s.finish(SessionAbandoned) }

func (s Session) finish(status SessionStatus) (Session, error) {
	if !s.State.Status.isOpen() {
		return s, fmt.Errorf("%w: session is %s", ErrInvalidTransition, s.State.Status)
	}
	s.State.Status = status
	s.State.Awaiting = nil
	s.Lease = nil
	return s, nil
}
