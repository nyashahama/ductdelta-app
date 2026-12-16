package web

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"slices"

	"github.com/a-h/templ"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
)

const libraryCSS = `
body { margin: 0; font: 1rem/1.5 system-ui, sans-serif; color: #16202b; background: #f8fafc; }
main { box-sizing: border-box; margin-inline: auto; padding: 1.25rem; max-width: 60rem; }
a { color: #17578d; }
img { max-width: 100%; height: auto; border: 1px solid #b9c7d3; }
pre { white-space: pre-wrap; overflow-wrap: anywhere; }
table { border-collapse: collapse; width: 100%; }
th, td { text-align: left; vertical-align: top; padding: .5rem; border-bottom: 1px solid #b9c7d3; overflow-wrap: anywhere; }
thead th { overflow-wrap: normal; }
form, fieldset { display: grid; gap: .625rem; max-width: 36rem; margin: 1rem 0; }
fieldset div { display: grid; gap: .25rem; }
label { display: block; }
input:not([type="checkbox"]), select, button { font: inherit; min-height: 3rem; max-width: 100%; padding: .45rem; }
button { justify-self: start; }
:focus-visible { outline: 3px solid #16202b; outline-offset: 3px; }

/* Managers open the upload and progress pages in the phone browser. */
main > p:first-child { margin-top: 0; }
main > p > a, .manual-fields fieldset > a, #manual-progress a {
  display: inline-flex; align-items: center; min-height: 3rem; min-width: 3rem;
  max-width: 100%; overflow-wrap: anywhere;
}
h1 { overflow-wrap: anywhere; font-size: clamp(1.5rem, 8.5vw, 2rem); line-height: 1.2; }
#manual-progress { padding: 1rem; border-radius: 1rem; background: #e8efff; overflow-wrap: anywhere; }
#manual-progress p { margin: 0; }
#manual-progress [role="status"] { font-weight: 600; }
#manual-progress [role="status"]::first-letter { text-transform: uppercase; }
.manual-fields { gap: 1rem; overflow-wrap: anywhere; }
.manual-fields * { box-sizing: border-box; min-width: 0; }
.manual-fields label, .manual-fields legend { font-weight: 600; }
.manual-fields input:not([type="checkbox"], [type="hidden"]), .manual-fields select {
  display: block; width: 100%; margin-top: .25rem; padding: .625rem;
  font-weight: 400; color: inherit; background: white; border: 1px solid #738195; border-radius: .75rem;
}
.manual-fields input[type="file"] { padding: 0; }
.manual-fields button, .manual-fields input::file-selector-button {
  min-height: 3rem; padding: .5rem .875rem; border: 0; border-radius: .75rem;
  font: inherit; font-weight: 600; background: #e8efff; color: #193fcd; cursor: pointer;
}
.manual-fields input::file-selector-button { margin-right: .5rem; border-radius: .75rem 0 0 .75rem; }
.manual-fields button { justify-self: stretch; }
.manual-fields button[type="submit"] { color: white; background: #193fcd; }
.manual-fields button:disabled { opacity: .65; cursor: wait; }
.manual-fields fieldset { margin: 0; padding: .75rem; border: 1px solid #b9c7d3; border-radius: 1rem; }
.manual-fields p { margin: 0; }
.manual-fields [data-model-results]:empty { display: none; }
.manual-fields [data-model-results] label { display: flex; gap: .5rem; align-items: center; min-height: 3rem; font-weight: 400; }
.manual-fields input[type="checkbox"] { flex: none; width: 1.25rem; height: 1.25rem; accent-color: #193fcd; }
`

type manualLibraryReader interface {
	Page(context.Context, auth.Principal, domain.PageID) (domain.ManualPage, error)
	Document(context.Context, auth.Principal, domain.DocumentID) (domain.Manual, error)
	Documents(context.Context, auth.Principal, domain.ManualFilter) (domain.ManualList, error)
}

func manualPending(status string) bool { return status == "uploaded" || status == "processing" }
func manualFailed(status string) bool  { return status == "failed" || status == "ready_with_gaps" }
func manualStatusText(status string) string {
	if status == "ready_with_gaps" {
		return "Ready with gaps"
	}
	return status
}

func manualListURL(cursor, model string) string {
	const path = "/admin/documents"
	query := url.Values{}
	if cursor != "" {
		query.Set("cursor", cursor)
	}
	if model != "" {
		query.Set("equipment_model_id", model)
	}
	if len(query) == 0 {
		return path
	}
	return path + "?" + query.Encode()
}

func registerLibraryPages(mux *http.ServeMux, service manualLibraryReader, identify func(*http.Request) (auth.Principal, error), credentials *auth.Credentials) {
	mux.HandleFunc("GET /assets/library.css", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/css; charset=utf-8")
		_, _ = io.WriteString(w, libraryCSS)
	})
	render := func(pattern string, f func(*http.Request, auth.Principal) (templ.Component, error)) {
		mux.HandleFunc(pattern, func(w http.ResponseWriter, r *http.Request) {
			who, err := identify(r)
			if err != nil {
				WriteProblem(w, r, err)
				return
			}
			component, err := f(r, who)
			if err != nil {
				WriteProblem(w, r, err)
				return
			}
			renderIdentityHTML(w, r, http.StatusOK, component)
		})
	}
	render("GET /app/library/pages/{id}", func(r *http.Request, who auth.Principal) (templ.Component, error) {
		id, err := domain.ParsePageID(r.PathValue("id"))
		if err != nil {
			return nil, err
		}
		page, err := service.Page(r.Context(), who, id)
		return manualPageView(page), err
	})
	render("GET /admin/documents", func(r *http.Request, who auth.Principal) (templ.Component, error) {
		if err := auth.Require(who, auth.ManageDocuments, auth.Resource{TenantID: who.TenantID}); err != nil {
			return nil, err
		}
		filter := domain.ManualFilter{Limit: 50}
		if value := r.URL.Query().Get("equipment_model_id"); value != "" {
			model, err := domain.ParseEquipmentModelID(value)
			if err != nil {
				return nil, err
			}
			filter.Model = model.String()
		}
		if cursor := r.URL.Query().Get("cursor"); cursor != "" {
			id, err := domain.ParseDocumentID(cursor)
			if err != nil {
				return nil, err
			}
			filter.BeforeID = id.String()
		}
		docs, err := service.Documents(r.Context(), who, filter)
		if err != nil {
			return nil, err
		}
		pending := slices.ContainsFunc(docs.Items, func(doc domain.Manual) bool { return manualPending(doc.Status) })
		pollURL := ""
		if pending {
			pollURL = manualListURL(filter.BeforeID, filter.Model)
		}
		if r.Header.Get("HX-Request") == "true" && r.Header.Get("HX-Target") == "manual-list" && r.Header.Get("HX-History-Restore-Request") != "true" {
			return manualListFragment(docs, pollURL, filter.Model), nil
		}
		return manualListView(docs, pollURL, filter.Model, credentials != nil), nil
	})
	render("GET /admin/documents/{id}", func(r *http.Request, who auth.Principal) (templ.Component, error) {
		if err := auth.Require(who, auth.ManageDocuments, auth.Resource{TenantID: who.TenantID}); err != nil {
			return nil, err
		}
		id, err := domain.ParseDocumentID(r.PathValue("id"))
		if err != nil {
			return nil, err
		}
		manual, err := service.Document(r.Context(), who, id)
		if err != nil {
			return nil, err
		}
		data := manualProgressData{Manual: manual, CanEdit: credentials != nil, Kinds: manualKinds}
		if credentials != nil {
			data.CSRF = credentials.CSRF(who.SessionID.String())
			if err := json.Unmarshal(manual.EquipmentModels, &data.Models); err != nil {
				return nil, err
			}
		}
		return manualProgressView(data), nil
	})
}
