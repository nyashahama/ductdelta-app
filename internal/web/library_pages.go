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

func manualListURL(cursor string) string {
	const path = "/admin/documents"
	if cursor == "" {
		return path
	}
	return path + "?" + url.Values{"cursor": {cursor}}.Encode()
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
			pollURL = manualListURL(filter.BeforeID)
		}
		if r.Header.Get("HX-Request") == "true" && r.Header.Get("HX-Target") == "manual-list" && r.Header.Get("HX-History-Restore-Request") != "true" {
			return manualListFragment(docs, pollURL), nil
		}
		return manualListView(docs, pollURL, credentials != nil), nil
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
