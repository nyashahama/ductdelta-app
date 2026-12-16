package web

import (
	"bytes"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"

	"github.com/nyashahama/ductdelta-app/internal/app"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
)

func (h tenantDataHTTP) visitTemplate(w http.ResponseWriter, _ *http.Request, _ auth.Principal) error {
	var content bytes.Buffer
	if err := app.WriteVisitTemplate(&content); err != nil {
		return err
	}
	csvHeaders(w, "service-visits", int64(content.Len()))
	_, _ = content.WriteTo(w)
	return nil
}

func (h tenantDataHTTP) visitComparison(w http.ResponseWriter, r *http.Request, p auth.Principal) error {
	csrf := h.csrf(p)
	var period domain.VisitRange
	form := func(status int, message string) {
		renderIdentityHTML(w, r, status, fieldPage("Compare service visits", csrf, true, visitForm(csrf, period, message)))
	}
	if r.Method == http.MethodGet || r.Method == http.MethodHead {
		form(http.StatusOK, "")
		return nil
	}
	if err := r.ParseMultipartForm(1 << 20); err != nil {
		return identityBodyError(err)
	}
	fields := r.PostForm
	period.From, period.Through, period.HistoryThrough = fields.Get("from"), fields.Get("through"), fields.Get("history_through")
	period.Expected, _ = strconv.Atoi(fields.Get("expected"))
	period.Complete = fields.Get("complete") == "yes"
	files := r.MultipartForm.File["visits"]
	if len(files) != 1 {
		form(http.StatusUnprocessableEntity, "Choose one service visit CSV.")
		return nil
	}
	file, err := files[0].Open()
	if err != nil {
		return err
	}
	defer func() { _ = file.Close() }()
	data, err := io.ReadAll(io.LimitReader(file, app.MaxVisitFileBytes+1))
	if err != nil {
		return err
	}
	report, err := h.service.CompareVisits(r.Context(), p, period, data, requestID(r.Context()))
	if problem, ok := errors.AsType[*domain.ValidationError](err); ok && len(problem.Fields) > 0 {
		form(http.StatusUnprocessableEntity, problem.Fields[0].Message)
		return nil
	}
	if err != nil {
		return err
	}
	// Deliver the exact snapshot shown, without a second request or retaining
	// customer data. The only variable portion is base64-encoded CSV.
	var csv bytes.Buffer
	if err := report.WriteCSV(&csv); err != nil {
		return err
	}
	download := "data:text/csv;charset=utf-8;base64," + base64.StdEncoding.EncodeToString(csv.Bytes())
	renderIdentityHTML(w, r, http.StatusOK, fieldPage("Visit comparison", csrf, true, visitResults(report, report.Summary(), download)))
	return nil
}

func returnCounts(c app.ReturnCounts) string {
	return fmt.Sprintf("%d recorded · %d none recorded · %d awaiting follow-up · %d open · %d incomplete · %d to confirm",
		c.Recorded, c.Clear, c.Pending, c.Open, c.Gap, c.Unresolved)
}

func visitActivity(use string) string {
	switch use {
	case "guided":
		return "Step issued"
	case "attempted":
		return "Started without a step"
	case "no_guidance":
		return "Order matched, no guidance"
	case "external_only":
		return "Office file only"
	default:
		return "Check order and unit"
	}
}

func comparisonState(w domain.VisitWindow) string {
	switch w.State {
	case domain.WindowClear:
		return "None recorded"
	case domain.WindowReturn:
		return "Return recorded · " + w.Ref
	case domain.WindowOpen:
		return "Visit still open"
	case domain.WindowPending:
		return "Awaiting follow-up"
	case domain.WindowUnresolved:
		return "Check the link to " + w.Ref
	default:
		return "History incomplete"
	}
}

func comparisonDecision(outcome domain.Outcome, source domain.OutcomeSource) string {
	if source == domain.OutcomeLead {
		return "Lead decision · " + string(outcome)
	}
	if source == domain.OutcomeLabeller {
		return "Automatic label · " + string(outcome)
	}
	return "Outcome pending"
}
