package web

import (
	"errors"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
)

type fixFormData struct {
	Target, CSRF, Key  string
	FollowUpJob        domain.JobID
	TechnicianStopped  bool
	Fix                domain.FixInput
	Version            int
	Existing           bool
	Message            string
	TestResult, Reason string
	Suggestions        []domain.SuggestedPart
}

func (data *fixFormData) useVisit(visit fieldSessionData) {
	data.FollowUpJob = visit.FollowUpJob
	data.TechnicianStopped = visit.Card != nil && visit.Card.TechnicianStopped
}

func (data *fixFormData) allowFollowUp(job domain.JobRecord) {
	if job.AssignedTo != nil && (job.Status == domain.JobOpen || job.Status == domain.JobInProgress) {
		data.FollowUpJob = job.ID
	}
}

func (h fieldHandlers) closeJobPage(w http.ResponseWriter, r *http.Request) {
	job, err := h.jobByPath(r)
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	if job.AssetID == nil {
		webIdentityRedirect(w, r, "/app/jobs/"+job.ID.String()+"/identify")
		return
	}
	data := h.newFixForm(r, "/app/jobs/"+job.ID.String()+"/close")
	data.allowFollowUp(job)
	data.Fix.Symptom = textValue(job.ReportedFault)
	renderIdentityHTML(w, r, http.StatusOK, fieldPage("Close without diagnosis", data.CSRF, requireBackOffice(r) == nil, fixForm(data)))
}

func (h fieldHandlers) newFixForm(r *http.Request, target string) fixFormData {
	id, _ := domain.ParseFixRecordID(newFieldKey())
	return fixFormData{
		Target: target, CSRF: h.creds.CSRF(fieldActor(r).SessionID.String()), Key: newFieldKey(),
		Fix: domain.FixInput{ID: id},
	}
}

func (h fieldHandlers) submitJobClose(w http.ResponseWriter, r *http.Request) {
	id, err := domain.ParseJobID(r.PathValue("id"))
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	h.submitFixForm(w, r, domain.FixClose{JobID: id}, "Close without diagnosis")
}

func (data fixFormData) confirmedFix() (domain.FixInput, error) {
	fix := data.Fix
	if fix.ServiceResult.Label() == "" {
		return fix, &domain.ValidationError{Fields: []domain.FieldError{{Field: "service_result", Message: "Choose whether service was restored and checked."}}}
	}
	verification := strings.TrimSpace(data.TestResult)
	if fix.ServiceResult == domain.ServiceUnverified {
		verification = strings.TrimSpace(data.Reason)
	}
	if data.Existing && verification == "" {
		// An unchanged result may retain the check already in the report.
		// ResultAfter compares the evidence against the committed version.
		return fix, nil
	}
	if verification == "" {
		return fix, fix.ServiceResult.Validate(nil)
	}
	notes := textValue(fix.Notes)
	prefix := ""
	if data.Existing {
		if line, rest, _ := strings.Cut(notes, "\n"); strings.HasPrefix(line, "Repair check (step ") && strings.HasSuffix(line, " after.") {
			prefix = line + "\n"
			notes = rest
		}
		if strings.HasPrefix(notes, "Verification: ") {
			_, notes, _ = strings.Cut(notes, "\n")
		}
	}
	notes = strings.TrimSpace(prefix + "Verification: " + strings.Join(strings.Fields(verification), " ") + "\n" + notes)
	fix.Notes = &notes
	return fix, nil
}

func (h fieldHandlers) submitFixForm(w http.ResponseWriter, r *http.Request, close domain.FixClose, title string) {
	data, err := h.parseFixForm(r, false)
	if err == nil {
		close.Fix, err = data.confirmedFix()
	}
	if err == nil {
		close.Key, err = fieldKey(data.Key)
	}
	if err == nil {
		var record domain.ConfirmedFix
		record, _, err = h.service.CloseFix(r.Context(), fieldActor(r), close, requestID(r.Context()))
		if err == nil {
			webIdentityRedirect(w, r, "/app/fix-records/"+record.ID.String())
			return
		}
	}
	if errors.Is(err, domain.ErrValidation) {
		if !close.SessionID.IsZero() {
			if visit, readErr := h.sessionByPath(r); readErr == nil && !visit.ReadOnly {
				data.useVisit(visit)
			}
		} else if job, readErr := h.jobByPath(r); readErr == nil {
			data.allowFollowUp(job)
		}
	}
	h.renderCloseFailure(w, r, data, title, err)
}

func (h fieldHandlers) renderCloseFailure(w http.ResponseWriter, r *http.Request, data fixFormData, title string, err error) {
	if validation, ok := errors.AsType[*domain.ValidationError](err); ok && len(validation.Fields) > 0 {
		data.Message = validation.Fields[0].Message
		renderIdentityHTML(w, r, http.StatusUnprocessableEntity, fieldPage(title, data.CSRF, requireBackOffice(r) == nil, fixForm(data)))
		return
	}
	WriteProblem(w, r, err)
}

func (h fieldHandlers) parseFixForm(r *http.Request, existing bool) (fixFormData, error) {
	data := fixFormData{Target: r.URL.Path, CSRF: h.creds.CSRF(fieldActor(r).SessionID.String()), Existing: existing}
	if err := r.ParseForm(); err != nil {
		return data, identityBodyError(err)
	}
	fields := r.PostForm
	data.Key = fields.Get("idempotency_key")
	data.TestResult = fields.Get("test_result")
	data.Reason = fields.Get("unverified_reason")
	rawID := fields.Get("fix_id")
	if existing {
		rawID = r.PathValue("id")
	}
	id, err := domain.ParseFixRecordID(rawID)
	if err != nil {
		return data, err
	}
	if existing {
		data.Version, err = strconv.Atoi(fields.Get("version"))
		if err != nil || data.Version < 1 {
			return data, domain.ErrBadRequest
		}
	}
	data.Fix = domain.FixInput{
		ServiceResult: domain.ServiceResult(fields.Get("service_result")),
		ID:            id, Symptom: fields.Get("symptom"), RootCause: fields.Get("root_cause"),
		Action: fields.Get("action"), Notes: formText(r, "notes"), AcceptedBrainConclusion: fields.Get("accepted") == "yes",
	}
	for _, code := range strings.FieldsFunc(fields.Get("fault_codes"), func(r rune) bool { return r == ',' || r == '\n' }) {
		if code = strings.TrimSpace(code); code != "" {
			data.Fix.FaultCodes = append(data.Fix.FaultCodes, code)
		}
	}
	return parseFixLedger(data, fields)
}

func parseFixLedger(data fixFormData, fields url.Values) (fixFormData, error) {
	parts, descriptions, quantities := fields["part_number"], fields["part_description"], fields["part_quantity"]
	if len(parts) != len(descriptions) || len(parts) != len(quantities) || len(parts) > 30 {
		return data, domain.ErrBadRequest
	}
	var firstError error
	for i, part := range parts {
		if part == "" && descriptions[i] == "" && quantities[i] == "" {
			continue
		}
		var description *string
		if value := strings.TrimSpace(descriptions[i]); value != "" {
			description = &value
		}
		quantity, err := strconv.ParseFloat(quantities[i], 64)
		data.Fix.PartsUsed = append(data.Fix.PartsUsed, domain.FixPart{PartNumber: part, Description: description, Quantity: quantity})
		if err != nil && firstError == nil {
			firstError = &domain.ValidationError{Fields: []domain.FieldError{{Field: "parts_used", Message: "Enter a quantity for each part used."}}}
		}
	}
	refrigerants, recovered, charged := fields["refrigerant"], fields["recovered_lb"], fields["charged_lb"]
	if len(refrigerants) != len(recovered) || len(refrigerants) != len(charged) || len(refrigerants) > 5 {
		return data, domain.ErrBadRequest
	}
	for i, refrigerant := range refrigerants {
		if refrigerant == "" && recovered[i] == "" && charged[i] == "" {
			continue
		}
		recoveredLB, recoveryErr := parseOptionalQuantity(recovered[i])
		chargedLB, chargeErr := parseOptionalQuantity(charged[i])
		data.Fix.Refrigerant = append(data.Fix.Refrigerant, domain.FixRefrigerant{
			Refrigerant: refrigerant, RecoveredLB: recoveredLB, ChargedLB: chargedLB,
		})
		if (recoveryErr != nil || chargeErr != nil) && firstError == nil {
			firstError = &domain.ValidationError{Fields: []domain.FieldError{{Field: "refrigerant", Message: "Enter refrigerant amounts in pounds."}}}
		}
	}
	return data, firstError
}

func parseOptionalQuantity(raw string) (float64, error) {
	if raw == "" {
		return 0, nil
	}
	return strconv.ParseFloat(raw, 64)
}

func (h fieldHandlers) fixPage(w http.ResponseWriter, r *http.Request) {
	fix, err := h.fixByPath(r)
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	h.renderFixPage(w, r, fix, nil, http.StatusOK)
}

func (h fieldHandlers) adminFixPage(w http.ResponseWriter, r *http.Request) {
	if err := requireBackOffice(r); err != nil {
		WriteProblem(w, r, err)
		return
	}
	fix, err := h.fixByPath(r)
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	h.renderFixPage(w, r, fix, &reviewForm{TeamNote: fix.TeamNote}, http.StatusOK)
}

func (h fieldHandlers) renderFixPage(w http.ResponseWriter, r *http.Request, fix domain.ConfirmedFix, review *reviewForm, status int) {
	admin := review != nil
	actor := fieldActor(r)
	csrf := h.creds.CSRF(actor.SessionID.String())
	canEdit := admin || canEditConfirmedFix(actor, fix)
	form := fixFormData{
		Target: r.URL.Path, CSRF: csrf, Key: newFieldKey(), Fix: fix.FixInput, Version: fix.Version, Existing: true,
	}
	// Reconfirm deliberately when changing evidence. Do not replay the
	// previously submitted service claim as part of a new edit.
	form.Fix.ServiceResult = ""
	if admin {
		form.Target = "/admin/fixes/" + fix.ID.String()
		history, err := h.service.ReviewHistory(r.Context(), actor, fix.ID)
		if err != nil {
			WriteProblem(w, r, err)
			return
		}
		review.History = history
	}
	var transcript *fieldSessionData
	if admin && fix.SessionID != nil && h.features.Diagnosis != nil {
		if data, err := h.sessionData(r, *fix.SessionID); err == nil {
			transcript = &data
		}
	}
	renderIdentityHTML(w, r, status, fieldPage("Confirmed fix", csrf, requireBackOffice(r) == nil, fixConfirmation(fix, form, canEdit, review, transcript)))
}

func (h fieldHandlers) editFixPage(w http.ResponseWriter, r *http.Request) {
	admin := strings.HasPrefix(r.URL.Path, "/admin/")
	if admin {
		if err := requireBackOffice(r); err != nil {
			WriteProblem(w, r, err)
			return
		}
	}
	form, err := h.parseFixForm(r, true)
	if err != nil {
		h.renderCloseFailure(w, r, form, "Edit fix", err)
		return
	}
	key, err := fieldKey(form.Key)
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	input := domain.FixEdit{
		ID: form.Fix.ID, Version: form.Version, Key: key,
		Patch: domain.FixPatch{
			RootCause: &form.Fix.RootCause, Action: &form.Fix.Action,
			Notes: domain.FieldChange[string]{Present: true, Value: form.Fix.Notes}, FaultCodes: &form.Fix.FaultCodes,
			PartsUsed: &form.Fix.PartsUsed, Refrigerant: &form.Fix.Refrigerant,
		},
	}
	if form.Fix.ServiceResult != "" {
		confirmed, confirmErr := form.confirmedFix()
		if confirmErr != nil {
			h.renderCloseFailure(w, r, form, "Edit fix", confirmErr)
			return
		}
		input.Patch.Notes.Value = confirmed.Notes
		input.Patch.ServiceResult = &form.Fix.ServiceResult
	}
	if _, err := h.service.EditFix(r.Context(), fieldActor(r), input, requestID(r.Context())); err != nil {
		if stale, ok := errors.AsType[*domain.VersionMismatchError](err); ok {
			if current, ok := stale.Current.(domain.ConfirmedFix); ok {
				renderIdentityHTML(w, r, http.StatusPreconditionFailed, fieldPage("Fix changed", form.CSRF, requireBackOffice(r) == nil, staleFix(form, current)))
				return
			}
		}
		h.renderCloseFailure(w, r, form, "Edit fix", err)
		return
	}
	webIdentityRedirect(w, r, r.URL.Path)
}

func (h fieldHandlers) adminFixesPage(w http.ResponseWriter, r *http.Request) {
	if err := requireBackOffice(r); err != nil {
		WriteProblem(w, r, err)
		return
	}
	limit, err := fieldPageLimit(r)
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	query := r.URL.Query()
	filter := domain.ReviewFilter{Search: query.Get("q"), Outcome: domain.Outcome(query.Get("outcome")), Limit: limit + 1}
	if value := query.Get("reviewed"); value != "" {
		reviewed, err := strconv.ParseBool(value)
		if err != nil {
			WriteProblem(w, r, domain.ErrBadRequest)
			return
		}
		filter.Reviewed = &reviewed
	}
	if err := readFieldCursor(query.Get("cursor"), &filter.After); err != nil {
		WriteProblem(w, r, err)
		return
	}
	rows, err := h.service.ReviewQueue(r.Context(), fieldActor(r), filter)
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	items := fieldPagedItems(rows, limit, func(item domain.ReviewItem) any { return item.ReviewCursor })
	csrf := h.creds.CSRF(fieldActor(r).SessionID.String())
	renderIdentityHTML(w, r, http.StatusOK, fieldPage("Fix reviews", csrf, true, reviewFixList(items, query)))
}

func reviewAge(days int) string {
	switch days {
	case 0:
		return "Today"
	case 1:
		return "Yesterday"
	default:
		return strconv.Itoa(days) + " days ago"
	}
}

func nextFixPage(query url.Values, cursor string) string {
	next := url.Values{"cursor": {cursor}}
	for _, field := range []string{"reviewed", "outcome", "limit", "q"} {
		if value := query.Get(field); value != "" {
			next.Set(field, value)
		}
	}
	return "/admin/fixes?" + next.Encode()
}

func canEditConfirmedFix(actor auth.Principal, fix domain.ConfirmedFix) bool {
	return actor.UserID == fix.ConfirmedBy && fix.ReviewedAt == nil && time.Now().Before(fix.EditableUntil)
}

func quantityValue(quantity float64) string {
	if quantity == 0 {
		return ""
	}
	return strconv.FormatFloat(quantity, 'f', -1, 64)
}
