package web

import (
	_ "embed"
	"encoding/json"
	"io"
	"net/http"
	"strconv"
	"strings"

	"github.com/nyashahama/ductdelta-app/internal/app"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
)

//go:embed static/tenant-data.js
var tenantDataJS string

type tenantDataHTTP struct {
	service     *app.TenantData
	identify    func(*http.Request) (auth.Principal, error)
	credentials *auth.Credentials
}

func RegisterTenantData(mux *http.ServeMux, service *app.TenantData, identify func(*http.Request) (auth.Principal, error), credentials ...*auth.Credentials) {
	h := tenantDataHTTP{service: service, identify: identify}
	if len(credentials) > 0 {
		h.credentials = credentials[0]
	}
	mux.HandleFunc("POST /v1/imports", h.api(h.createImport))
	mux.HandleFunc("GET /v1/imports/{id}", h.api(h.getImport))
	mux.HandleFunc("GET /v1/exports", h.api(h.listExports))
	mux.HandleFunc("POST /v1/exports", h.api(h.createExport))
	mux.HandleFunc("GET /v1/exports/{id}", h.api(h.getExport))
	mux.HandleFunc("GET /admin/imports", h.page(h.importsPage))
	mux.HandleFunc("GET /admin/imports/templates/{kind}", h.page(h.importTemplate))
	mux.HandleFunc("GET /admin/imports/{id}", h.page(h.importPage))
	mux.HandleFunc("POST /admin/imports/{id}/apply", h.page(h.applyPage))
	mux.HandleFunc("GET /admin/exports", h.page(h.exportsPage))
	mux.HandleFunc("GET /admin/exports/work-orders.csv", h.page(h.workOrders))
	mux.HandleFunc("GET /admin/visits", h.page(h.visitComparison))
	mux.HandleFunc("POST /admin/visits", h.page(h.visitComparison))
	mux.HandleFunc("GET /admin/visits/template.csv", h.page(h.visitTemplate))
	mux.HandleFunc("POST /admin/exports", h.page(h.requestExportPage))
	mux.HandleFunc("GET /admin/exports/{id}", h.page(h.exportPage))
	mux.HandleFunc("GET /assets/tenant-data.js", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/javascript; charset=utf-8")
		_, _ = io.WriteString(w, tenantDataJS)
	})
}

func (h tenantDataHTTP) api(action func(http.ResponseWriter, *http.Request, auth.Principal) (any, int, error)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		p, err := h.identify(r)
		if err != nil {
			WriteProblem(w, r, err)
			return
		}
		body, status, err := action(w, r, p)
		if err != nil {
			WriteProblem(w, r, err)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Cache-Control", "no-store")
		w.WriteHeader(status)
		_ = json.NewEncoder(w).Encode(body)
	}
}
func (h tenantDataHTTP) createImport(w http.ResponseWriter, r *http.Request, p auth.Principal) (any, int, error) {
	var form domain.ImportRequest
	if err := decodeLibrary(w, r, &form); err != nil {
		return nil, 0, err
	}
	imported, err := h.service.CreateImport(r.Context(), p, form, requestID(r.Context()))
	return imported, http.StatusAccepted, err
}
func (h tenantDataHTTP) getImport(_ http.ResponseWriter, r *http.Request, p auth.Principal) (any, int, error) {
	id, err := domain.ParseImportID(r.PathValue("id"))
	if err != nil {
		return nil, 0, err
	}
	out, err := h.service.Import(r.Context(), p, id)
	return out, http.StatusOK, err
}
func (h tenantDataHTTP) createExport(w http.ResponseWriter, r *http.Request, p auth.Principal) (any, int, error) {
	var form domain.ExportRequest
	if err := decodeLibrary(w, r, &form); err != nil {
		return nil, 0, err
	}
	out, created, err := h.service.CreateExport(r.Context(), p, form.ID, requestID(r.Context()))
	status := http.StatusOK
	if created {
		status = http.StatusAccepted
	}
	return out, status, err
}
func (h tenantDataHTTP) getExport(_ http.ResponseWriter, r *http.Request, p auth.Principal) (any, int, error) {
	id, err := domain.ParseExportID(r.PathValue("id"))
	if err != nil {
		return nil, 0, err
	}
	out, err := h.service.Export(r.Context(), p, id)
	return out, http.StatusOK, err
}
func (h tenantDataHTTP) listExports(_ http.ResponseWriter, r *http.Request, p auth.Principal) (any, int, error) {
	limit, cursor, err := exportFilters(r)
	if err != nil {
		return nil, 0, err
	}
	out, err := h.service.Exports(r.Context(), p, limit, cursor)
	return out, http.StatusOK, err
}
func exportFilters(r *http.Request) (int, *domain.ExportID, error) {
	var cursor *domain.ExportID
	limit := 50
	if raw := r.URL.Query().Get("limit"); raw != "" {
		value, err := strconv.Atoi(raw)
		if err != nil || value < 1 || value > 100 {
			return 0, nil, domain.ErrBadRequest
		}
		limit = value
	}
	if raw := r.URL.Query().Get("cursor"); raw != "" {
		id, err := domain.ParseExportID(raw)
		if err != nil {
			return 0, nil, err
		}
		cursor = &id
	}
	return limit, cursor, nil
}

func (h tenantDataHTTP) page(action func(http.ResponseWriter, *http.Request, auth.Principal) error) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		p, err := h.identify(r)
		if err == nil {
			err = auth.Require(p, auth.ManageTenantData, auth.Resource{TenantID: p.TenantID})
		}
		if err == nil {
			err = action(w, r, p)
		}
		if err != nil {
			WriteProblem(w, r, err)
		}
	}
}
func (h tenantDataHTTP) csrf(p auth.Principal) string {
	if h.credentials == nil {
		return ""
	}
	return h.credentials.CSRF(p.SessionID.String())
}
func (h tenantDataHTTP) importsPage(w http.ResponseWriter, r *http.Request, p auth.Principal) error {
	imports, err := h.service.Imports(r.Context(), p)
	if err != nil {
		return err
	}
	csrf := h.csrf(p)
	kind := r.URL.Query().Get("kind")
	renderIdentityHTML(w, r, http.StatusOK, fieldPage("CSV imports", csrf, true, importsOverview(imports, csrf, newFieldKey(), kind)))
	return nil
}
func (h tenantDataHTTP) importPage(w http.ResponseWriter, r *http.Request, p auth.Principal) error {
	id, err := domain.ParseImportID(r.PathValue("id"))
	if err != nil {
		return err
	}
	out, err := h.service.Import(r.Context(), p, id)
	if err != nil {
		return err
	}
	csrf := h.csrf(p)
	renderIdentityHTML(w, r, http.StatusOK, fieldPage("CSV import", csrf, true, importDetails(out, csrf, newFieldKey())))
	return nil
}
func (h tenantDataHTTP) applyPage(w http.ResponseWriter, r *http.Request, p auth.Principal) error {
	id, err := domain.ParseImportID(r.PathValue("id"))
	if err != nil {
		return err
	}
	preview, err := h.service.Import(r.Context(), p, id)
	if err != nil {
		return err
	}
	if preview.Mode != "dry_run" || preview.Status != "done" {
		return domain.ErrConflict
	}
	if err := r.ParseForm(); err != nil {
		return domain.ErrBadRequest
	}
	newID, err := domain.ParseImportID(r.PostForm.Get("import_id"))
	if err != nil {
		return err
	}
	applied, err := h.service.CreateImport(r.Context(), p, domain.ImportRequest{ID: newID, Kind: preview.Kind, FileKey: preview.FileKey, Mode: "apply"}, requestID(r.Context()))
	if err != nil {
		return err
	}
	webIdentityRedirect(w, r, "/admin/imports/"+applied.ID.String())
	return nil
}
func (h tenantDataHTTP) exportsPage(w http.ResponseWriter, r *http.Request, p auth.Principal) error {
	limit, cursor, err := exportFilters(r)
	if err != nil {
		return err
	}
	list, err := h.service.Exports(r.Context(), p, limit, cursor)
	if err != nil {
		return err
	}
	csrf := h.csrf(p)
	renderIdentityHTML(w, r, http.StatusOK, fieldPage("Data exports", csrf, true, exportsOverview(list, csrf, newFieldKey())))
	return nil
}
func (h tenantDataHTTP) requestExportPage(w http.ResponseWriter, r *http.Request, p auth.Principal) error {
	if err := r.ParseForm(); err != nil {
		return domain.ErrBadRequest
	}
	id, err := domain.ParseExportID(r.PostForm.Get("export_id"))
	if err != nil {
		return err
	}
	out, _, err := h.service.CreateExport(r.Context(), p, id, requestID(r.Context()))
	if err != nil {
		return err
	}
	webIdentityRedirect(w, r, "/admin/exports/"+out.ID.String())
	return nil
}
func (h tenantDataHTTP) exportPage(w http.ResponseWriter, r *http.Request, p auth.Principal) error {
	id, err := domain.ParseExportID(r.PathValue("id"))
	if err != nil {
		return err
	}
	out, err := h.service.Export(r.Context(), p, id)
	if err != nil {
		return err
	}
	csrf := h.csrf(p)
	renderIdentityHTML(w, r, http.StatusOK, fieldPage("Data export", csrf, true, exportDetails(out)))
	return nil
}

func dataCount(n *int) string {
	if n == nil {
		return "—"
	}
	return strconv.Itoa(*n)
}

func serialWarning(rows []int) string {
	if len(rows) == 1 {
		return "Check CSV row " + strconv.Itoa(rows[0]) + "."
	}
	numbers := make([]string, len(rows))
	for i, row := range rows {
		numbers[i] = strconv.Itoa(row)
	}
	return "Check CSV rows " + strings.Join(numbers, ", ") + "."
}

func dataStatusLabel(status string) string {
	switch status {
	case "queued":
		return "Queued"
	case "running":
		return "Processing"
	case "done":
		return "Completed"
	case "ready":
		return "Ready"
	case "expired":
		return "Expired"
	case "failed":
		return "Failed"
	default:
		return status
	}
}
func importModeLabel(mode string) string {
	if mode == "dry_run" {
		return "Dry run"
	}
	return "Applied import"
}
func importKindLabel(kind string) string {
	switch kind {
	case "sites":
		return "Sites"
	case "assets":
		return "Assets"
	case "jobs":
		return "Work orders and history"
	default:
		return kind
	}
}

func hasImportChanges(item domain.ImportRecord) bool {
	return item.RowsCreated != nil && *item.RowsCreated > 0 || item.RowsUpdated != nil && *item.RowsUpdated > 0
}

func unchangedRows(item domain.ImportRecord) string {
	if item.RowsTotal == nil || item.RowsCreated == nil || item.RowsUpdated == nil || item.RowsRejected == nil {
		return "—"
	}
	return strconv.Itoa(*item.RowsTotal - *item.RowsCreated - *item.RowsUpdated - *item.RowsRejected)
}
