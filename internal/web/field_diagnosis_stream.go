package web

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/a-h/templ"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/observe"
)

func (h fieldHandlers) diagnosisPageStream(w http.ResponseWriter, r *http.Request) {
	id, err := domain.ParseSessionID(r.PathValue("id"))
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	if h.features.Sessions == nil {
		WriteProblem(w, r, domain.ErrDegraded)
		return
	}
	initial, err := h.sessionData(r, id)
	if initial.ReadOnly {
		err = domain.ErrForbidden
	}
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	ctx := r.Context()
	notices, err := h.features.Sessions.Subscribe(ctx, id)
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	if err := h.features.Diagnosis.Recover(ctx, fieldActor(r).TenantID, id); err != nil {
		WriteProblem(w, r, err)
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache, no-transform")
	w.Header().Set("X-Accel-Buffering", "no")
	control := http.NewResponseController(w)
	if control.Flush() != nil {
		return
	}
	defer observe.Stream()()
	timer := time.NewTicker(8 * time.Second)
	defer timer.Stop()
	for {
		data, err := h.sessionData(r, id)
		if err != nil {
			_ = writeFieldFrame(w, "error", "Could not load this diagnostic step. Reload the session to check again.")
			return
		}
		if !data.Pending {
			if !streamSessionActive(ctx) {
				return
			}
			kind := "card"
			if data.Card == nil && data.State.LastError != nil {
				kind = "error"
			}
			_ = fieldSSEComponent(w, r, kind, fieldDiagnosisStep(data))
			return
		}
		select {
		case <-ctx.Done():
			return
		case notice, ok := <-notices:
			if !ok || !streamSessionActive(ctx) {
				return
			}
			var thin struct {
				Type  string `json:"type"`
				Stage string `json:"stage"`
			}
			if json.Unmarshal([]byte(notice.Payload), &thin) == nil && thin.Type == "progress" {
				if writeFieldFrame(w, "progress", fieldStageLabel(thin.Stage)) != nil {
					return
				}
			}
		case <-timer.C:
			if !streamSessionActive(ctx) || writeFieldFrame(w, "heartbeat", "") != nil {
				return
			}
		}
	}
}

func writeFieldFrame(w http.ResponseWriter, kind, data string) error {
	control := http.NewResponseController(w)
	if err := control.SetWriteDeadline(time.Now().Add(10 * time.Second)); err != nil && err != http.ErrNotSupported {
		return err
	}
	if _, err := fmt.Fprintf(w, "event: %s\n", kind); err != nil {
		return err
	}
	for _, line := range strings.Split(data, "\n") {
		if _, err := fmt.Fprintf(w, "data: %s\n", line); err != nil {
			return err
		}
	}
	if _, err := fmt.Fprint(w, "\n"); err != nil {
		return err
	}
	return control.Flush()
}

func fieldSSEComponent(w http.ResponseWriter, r *http.Request, kind string, component templ.Component) error {
	var body bytes.Buffer
	if err := component.Render(r.Context(), &body); err != nil {
		return err
	}
	return writeFieldFrame(w, kind, body.String())
}

func fieldStageLabel(stage string) string {
	switch stage {
	case "looking_up_fault_code":
		return "Checking fault codes"
	case "searching_manual":
		return "Searching manuals"
	case "reading_pages":
		return "Reading manual pages"
	case "checking_prior_fixes", "checking_asset_history":
		return "Checking service history"
	case "writing":
		return "Preparing the next step"
	}
	return "Checking job evidence"
}
