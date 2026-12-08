package web

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strconv"
	"time"

	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/observe"
)

func (s sessionRoutes) stream(w http.ResponseWriter, r *http.Request, p auth.Principal) error {
	id, err := domain.ParseSessionID(r.PathValue("id"))
	if err != nil {
		return err
	}
	var cursor int64
	if last := r.Header.Get("Last-Event-ID"); last != "" {
		cursor, err = strconv.ParseInt(last, 10, 64)
		if err != nil || cursor < 0 {
			return domain.ErrBadRequest
		}
	}
	ctx := r.Context()
	if _, err := s.diagnosis.Get(ctx, p, id); err != nil {
		return err
	}
	if s.hub == nil {
		return domain.ErrDegraded
	}
	notices, err := s.hub.Subscribe(ctx, id)
	if err != nil {
		return err
	}

	// LISTEN completes before looking for missed events or starting recovery.
	events, err := s.diagnosis.Replay(ctx, p, id, cursor)
	if err != nil {
		return err
	}
	if err := s.diagnosis.Recover(ctx, p.TenantID, id); err != nil {
		return err
	}

	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache, no-transform")
	w.Header().Set("X-Accel-Buffering", "no")
	control := http.NewResponseController(w)
	if control.Flush() != nil {
		return nil
	}
	replay := func(events []domain.Event) error {
		for _, event := range events {
			if err := streamSessionEvent(w, event); err != nil {
				return err
			}
			cursor = event.Seq
		}
		return nil
	}
	if !streamSessionActive(ctx) || replay(events) != nil {
		return nil
	}
	defer observe.Stream()()
	heartbeat := time.NewTicker(15 * time.Second)
	defer heartbeat.Stop()
	for {
		select {
		case <-ctx.Done():
			return nil
		case notice, ok := <-notices:
			if !ok || !streamSessionActive(ctx) {
				return nil
			}
			var thin struct {
				Type  string `json:"type"`
				Stage string `json:"stage"`
			}
			if !notice.Resync && json.Unmarshal([]byte(notice.Payload), &thin) == nil && thin.Type == "progress" {
				if writeSessionFrame(w, 0, "progress", map[string]string{"stage": thin.Stage}) != nil {
					return nil
				}
				continue
			}
			events, err := s.diagnosis.Replay(ctx, p, id, cursor)
			if err != nil || replay(events) != nil {
				return nil
			}
		case <-heartbeat.C:
			if !streamSessionActive(ctx) {
				return nil
			}
			events, err := s.diagnosis.Replay(ctx, p, id, cursor)
			if err != nil || replay(events) != nil || writeSessionFrame(w, 0, "heartbeat", struct{}{}) != nil {
				return nil
			}
		}
	}
}

func streamSessionEvent(w http.ResponseWriter, event domain.Event) error {
	switch event.Kind {
	case domain.EventStepCard:
		card, err := storedStepFrom(event)
		if err != nil {
			return err
		}
		return writeSessionFrame(w, event.Seq, "card", card)
	case domain.EventSupersededCard:
		var payload domain.SupersededCardPayload
		if err := json.Unmarshal(event.Payload, &payload); err != nil {
			return err
		}
		return writeSessionFrame(w, event.Seq, "superseded", map[string]int64{"for_seq": payload.ForSeq})
	case domain.EventError:
		var payload domain.ErrorPayload
		if err := json.Unmarshal(event.Payload, &payload); err != nil {
			return err
		}
		return writeSessionFrame(w, event.Seq, "error", struct {
			Code      string `json:"code"`
			Message   string `json:"message"`
			Retryable bool   `json:"retryable"`
		}{payload.Code, payload.Message, payload.Code != "budget_exceeded"})
	}
	return nil
}

func writeSessionFrame(w http.ResponseWriter, seq int64, kind string, data any) error {
	wire, err := json.Marshal(data)
	if err != nil {
		return err
	}
	control := http.NewResponseController(w)
	if err := control.SetWriteDeadline(time.Now().Add(10 * time.Second)); err != nil && err != http.ErrNotSupported {
		return err
	}
	if seq > 0 {
		if _, err := fmt.Fprintf(w, "id: %d\n", seq); err != nil {
			return err
		}
	}
	if _, err := fmt.Fprintf(w, "event: %s\ndata: %s\n\n", kind, wire); err != nil {
		return err
	}
	return control.Flush()
}
