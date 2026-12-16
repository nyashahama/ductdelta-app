package web

import (
	"net/http"
	"strconv"

	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
)

func (s sessionRoutes) visitHelp(w http.ResponseWriter, r *http.Request, p auth.Principal) error {
	id, err := domain.ParseSessionID(r.PathValue("id"))
	if err != nil {
		return err
	}
	state, err := s.diagnosis.VisitHelp(r.Context(), p, id)
	if err != nil {
		return err
	}
	return writeSessionJSON(w, http.StatusOK, state)
}

func (s sessionRoutes) askLead(w http.ResponseWriter, r *http.Request, p auth.Principal) error {
	id, err := domain.ParseSessionID(r.PathValue("id"))
	if err != nil {
		return err
	}
	q, err := readSessionBody[domain.LeadQuestion](w, r)
	if err != nil {
		return err
	}
	result, created, err := s.diagnosis.AskLead(r.Context(), p, id, q, requestID(r.Context()))
	if err != nil {
		return err
	}
	status := http.StatusOK
	if created {
		status = http.StatusCreated
	}
	return writeSessionJSON(w, status, result)
}

func (s sessionRoutes) cancelHelp(w http.ResponseWriter, r *http.Request, p auth.Principal) error {
	id, err := domain.ParseSessionID(r.PathValue("id"))
	if err != nil {
		return err
	}
	request, err := domain.ParseLeadRequestID(r.PathValue("request"))
	if err != nil {
		return err
	}
	if _, err = readSessionBody[struct{}](w, r); err != nil {
		return err
	}
	result, err := s.diagnosis.CancelHelp(r.Context(), p, id, request, requestID(r.Context()))
	if err != nil {
		return err
	}
	return writeSessionJSON(w, http.StatusOK, result)
}

func helpOffset(r *http.Request) (int, error) {
	raw := r.URL.Query().Get("offset")
	if raw == "" {
		return 0, nil
	}
	n, err := strconv.ParseUint(raw, 10, 31)
	if err != nil {
		return 0, domain.ErrBadRequest
	}
	return int(n), nil
}

func (s sessionRoutes) leadInbox(w http.ResponseWriter, r *http.Request, p auth.Principal) error {
	offset, err := helpOffset(r)
	if err != nil {
		return err
	}
	rows, err := s.diagnosis.LeadInbox(r.Context(), p, offset)
	if err != nil {
		return err
	}
	return writeSessionJSON(w, http.StatusOK, struct {
		Items []domain.LeadRequest `json:"items"`
		More  bool                 `json:"more"`
	}{rows[:min(len(rows), 50)], len(rows) > 50})
}

func (s sessionRoutes) assignedHelp(w http.ResponseWriter, r *http.Request, p auth.Principal) error {
	id, err := domain.ParseLeadRequestID(r.PathValue("request"))
	if err != nil {
		return err
	}
	result, err := s.diagnosis.AssignedHelp(r.Context(), p, id)
	if err != nil {
		return err
	}
	return writeSessionJSON(w, http.StatusOK, result)
}

func (s sessionRoutes) respondToHelp(w http.ResponseWriter, r *http.Request, p auth.Principal) error {
	id, err := domain.ParseLeadRequestID(r.PathValue("request"))
	if err != nil {
		return err
	}
	response, err := readSessionBody[domain.LeadResponse](w, r)
	if err != nil {
		return err
	}
	result, err := s.diagnosis.RespondToHelp(r.Context(), p, id, response, requestID(r.Context()))
	if err != nil {
		return err
	}
	return writeSessionJSON(w, http.StatusOK, result)
}
