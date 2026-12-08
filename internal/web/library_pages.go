package web

import (
	"encoding/json"
	"html/template"
	"io"
	"net/http"

	"github.com/nyashahama/ductdelta-app/internal/app"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
)

var libraryPageTemplate = template.Must(template.New("manual page").Parse(`<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/assets/library.css">
<title>{{.DocumentTitle}}, page {{.Number}}</title></head>
<body><main><p><a href="/app/library">Library</a></p>
<h1>{{.DocumentTitle}}</h1><p>Page {{.Number}}</p>
{{if .Warnings}}<section aria-labelledby="warnings"><h2 id="warnings">Warnings</h2>
<ul>{{range .Warnings}}<li>{{.}}</li>{{end}}</ul></section>{{end}}
<p><a href="{{.ImageURL}}"><img src="{{.ImageURL}}" alt="View page {{.Number}} of {{.DocumentTitle}} at full size" width="640"></a></p>
<details open><summary>Page text</summary><pre>{{.Text}}</pre></details>
</main></body></html>`))

var manualProgressTemplate = template.Must(template.New("manual progress").Funcs(template.FuncMap{"newKey": newFieldKey}).Parse(`<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/assets/library.css">
{{if and (not .CanEdit) (or (eq .Status "uploaded") (eq .Status "processing"))}}<meta http-equiv="refresh" content="5">{{end}}
{{if .CanEdit}}<meta name="csrf-token" content="{{.CSRF}}"><script src="/static/manual-editor.js" defer></script><script src="/static/htmx.min.js" defer></script>{{end}}
<title>{{.Title}}</title></head>
<body><main><p><a href="/admin/documents">Manuals</a></p><h1>{{.Title}}</h1>
<section id="manual-progress" {{if and .CanEdit (or (eq .Status "uploaded") (eq .Status "processing"))}}hx-get="/admin/documents/{{.ID}}/status" hx-trigger="every 5s" hx-swap="outerHTML"{{end}}>
<p role="status">{{if eq .Status "ready_with_gaps"}}Ready with gaps{{else}}{{.Status}}{{end}}</p>
<p>{{.PagesDone}} {{if eq .PagesDone 1}}page{{else}}pages{{end}} processed{{with .PageCount}} of {{.}}{{end}}</p>
{{if .FailureReason}}<p>{{.FailureReason}}</p>{{end}}
{{if .FailedPages}}<section><h2>Pages that need retry</h2><ul>
{{range .FailedPages}}<li>Page {{.}}</li>{{end}}</ul></section>{{end}}
</section>
{{if .CanEdit}}
<h2>Manual details</h2>
<form method="post" action="/admin/documents/{{.ID}}">
<input type="hidden" name="_csrf" value="{{.CSRF}}">
<input type="hidden" name="idempotency_key" value="{{newKey}}">
<input type="hidden" name="version" value="{{.Version}}">
<label>Title <input name="title" value="{{.Title}}" maxlength="300" required></label>
<label>Kind <select name="kind">
{{range .Kinds}}<option value="{{.}}" {{if eq . $.Kind}}selected{{end}}>{{.}}</option>{{end}}
</select></label>
<fieldset data-catalogue-picker><legend>Equipment models</legend>
<label>Find model <input type="search" data-model-search maxlength="100"></label>
<button type="button" data-find-models>Find models</button>
<div data-model-results>
{{range .Models}}<label><input name="equipment_model_ids" type="checkbox" value="{{.ID}}" checked data-model-label="{{.Manufacturer}} {{.Family}}"> {{.Manufacturer}} {{.Family}}</label>{{end}}
</div>
<p role="status" data-model-status></p>
</fieldset>
<button type="submit">Save manual details</button>
</form>
{{if or (eq .Status "failed") (eq .Status "ready_with_gaps")}}
<form method="post" action="/admin/documents/{{.ID}}/retry">
<input type="hidden" name="_csrf" value="{{.CSRF}}"><input type="hidden" name="idempotency_key" value="{{newKey}}">
<button type="submit">Retry failed pages</button>
</form>{{end}}
<form method="post" action="/admin/documents/{{.ID}}/delete" data-manual-delete>
<input type="hidden" name="_csrf" value="{{.CSRF}}">
<button type="submit">Delete manual</button>
</form>
{{end}}
</main></body></html>`))

var manualListTemplate = template.Must(template.New("manuals").Parse(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/assets/library.css">
<title>Manuals</title></head>
<body><main><h1>Manuals</h1>
{{if .CanEdit}}<p><a href="/admin/documents/new">Upload manual</a></p>{{end}}
{{if .Items}}<table><thead><tr><th scope="col">Manual</th><th scope="col">Status</th><th scope="col">Pages processed</th></tr></thead>
<tbody>{{range .Items}}<tr><th scope="row"><a href="/admin/documents/{{.ID}}">{{.Title}}</a></th>
<td>{{if eq .Status "ready_with_gaps"}}Ready with gaps{{else}}{{.Status}}{{end}}</td>
<td>{{.PagesDone}}{{with .PageCount}} / {{.}}{{end}}</td></tr>{{end}}</tbody></table>
{{if .NextCursor}}<p><a href="?cursor={{.NextCursor}}">Next page</a></p>{{end}}
{{else}}<p>No manuals have been uploaded.</p>{{end}}
</main></body></html>`))

const libraryCSS = `
body { margin: 0; font: 1rem/1.5 system-ui, sans-serif; color: #16202b; background: #f8fafc; }
main { box-sizing: border-box; margin-inline: auto; padding: 1.25rem; max-width: 60rem; }
a { color: #17578d; }
img { max-width: 100%; height: auto; border: 1px solid #b9c7d3; }
pre { white-space: pre-wrap; overflow-wrap: anywhere; }
table { border-collapse: collapse; width: 100%; }
th, td { text-align: left; vertical-align: top; padding: .5rem; border-bottom: 1px solid #b9c7d3; overflow-wrap: anywhere; }
form, fieldset { display: grid; gap: .625rem; max-width: 36rem; margin: 1rem 0; }
fieldset div { display: grid; gap: .25rem; }
label { display: block; }
input:not([type="checkbox"]), select, button { font: inherit; min-height: 3rem; max-width: 100%; padding: .45rem; }
button { justify-self: start; }
:focus-visible { outline: 3px solid #16202b; outline-offset: 3px; }
`

func registerLibraryPages(mux *http.ServeMux, service *app.Library, identify func(*http.Request) (auth.Principal, error), credentials *auth.Credentials) {
	mux.HandleFunc("GET /assets/library.css", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/css; charset=utf-8")
		_, _ = io.WriteString(w, libraryCSS)
	})
	render := func(pattern string, tpl *template.Template, f func(*http.Request, auth.Principal) (any, error)) {
		mux.HandleFunc(pattern, func(w http.ResponseWriter, r *http.Request) {
			who, err := identify(r)
			if err != nil {
				WriteProblem(w, r, err)
				return
			}
			model, err := f(r, who)
			if err != nil {
				WriteProblem(w, r, err)
				return
			}
			w.Header().Set("Cache-Control", "no-store")
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			_ = tpl.Execute(w, model)
		})
	}
	render("GET /app/library/pages/{id}", libraryPageTemplate, func(r *http.Request, who auth.Principal) (any, error) {
		id, err := domain.ParsePageID(r.PathValue("id"))
		if err != nil {
			return nil, err
		}
		return service.Page(r.Context(), who, id)
	})
	render("GET /admin/documents", manualListTemplate, func(r *http.Request, who auth.Principal) (any, error) {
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
		return struct {
			domain.ManualList
			CanEdit bool
		}{docs, credentials != nil}, err
	})
	render("GET /admin/documents/{id}", manualProgressTemplate, func(r *http.Request, who auth.Principal) (any, error) {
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
		return data, nil
	})
}
