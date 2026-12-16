package web

import (
	"errors"
	"net/http"
	"net/url"
	"strconv"
	"strings"

	"github.com/nyashahama/ductdelta-app/internal/domain"
)

type assetFormData struct {
	PhotoEnabled bool
	Job          domain.JobRecord
	Sites        []domain.SiteRecord
	Assets       []domain.AssetRecord
	CSRF         string
	AssetID      string
	MutationKey  string
	Duplicate    *domain.AssetRecord
}

func (h fieldHandlers) assetPage(w http.ResponseWriter, r *http.Request) {
	asset, err := h.assetByPath(r)
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	csrf := h.creds.CSRF(fieldActor(r).SessionID.String())
	renderIdentityHTML(w, r, http.StatusOK, fieldPage("Asset history", csrf, requireBackOffice(r) == nil, fieldAssetHistory(asset)))
}

func (h fieldHandlers) linkAssetPage(w http.ResponseWriter, r *http.Request) {
	h.renderLinkAssetPage(w, r, nil)
}

func (h fieldHandlers) renderLinkAssetPage(w http.ResponseWriter, r *http.Request, duplicate *domain.AssetRecord) {
	job, err := h.jobByPath(r)
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	data, err := h.assetLinkData(r, job)
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	status := http.StatusOK
	if duplicate != nil {
		status, data.Duplicate = http.StatusConflict, duplicate
	}
	renderIdentityHTML(w, r, status, fieldPage("Link an asset", data.CSRF, requireBackOffice(r) == nil, fieldAssetForm(data)))
}

func (h fieldHandlers) assetLinkData(r *http.Request, job domain.JobRecord) (assetFormData, error) {
	actor := fieldActor(r)
	data := assetFormData{
		Job: job, CSRF: h.creds.CSRF(actor.SessionID.String()), AssetID: newFieldKey(), MutationKey: newFieldKey(), PhotoEnabled: h.features.Assistant.CanReadNameplate(),
	}
	var err error
	data.Sites, err = h.service.Sites(r.Context(), actor, domain.SiteFilter{Query: r.URL.Query().Get("site"), Limit: 100})
	if err != nil {
		return data, err
	}
	data.Assets, err = h.service.Assets(r.Context(), actor, domain.AssetFilter{Query: r.URL.Query().Get("q"), Limit: 100})
	return data, err
}

func (h fieldHandlers) confirmAssetPage(w http.ResponseWriter, r *http.Request) {
	actor := fieldActor(r)
	action, err := jobFormAction(r)
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	if existing := r.PostForm.Get("asset_id"); existing != "" {
		assetID, err := domain.ParseAssetID(existing)
		if err == nil {
			_, err = h.service.UpdateJob(r.Context(), actor, domain.JobUpdate{JobAction: action, AssetID: &assetID})
		}
		if err != nil {
			WriteProblem(w, r, err)
			return
		}
	} else {
		input, err := newAssetFromForm(r)
		if err == nil {
			_, err = h.service.ConfirmAssetForJob(r.Context(), actor, action, input)
		}
		if conflict, ok := errors.AsType[*domain.ConflictError](err); ok {
			if existing, ok := conflict.Current.(domain.AssetRecord); ok {
				h.renderLinkAssetPage(w, r, &existing)
				return
			}
		}
		if err != nil {
			WriteProblem(w, r, err)
			return
		}
	}
	webIdentityRedirect(w, r, "/app/jobs/"+action.ID.String())
}

func newAssetFromForm(r *http.Request) (domain.AssetInput, error) {
	assetID, err := domain.ParseAssetID(r.PostForm.Get("new_asset_id"))
	if err != nil {
		return domain.AssetInput{}, err
	}
	siteID, err := domain.ParseSiteID(r.PostForm.Get("site_id"))
	if err != nil {
		return domain.AssetInput{}, err
	}
	input := domain.AssetInput{
		ID: assetID, SiteID: siteID, ManufacturerText: r.PostForm.Get("manufacturer_text"), ModelText: r.PostForm.Get("model_text"),
		Serial: formText(r, "serial"), Refrigerant: formText(r, "refrigerant"), Voltage: formText(r, "voltage"),
	}
	if raw := r.PostForm.Get("equipment_model_id"); raw != "" {
		id, err := domain.ParseEquipmentModelID(raw)
		if err != nil {
			return domain.AssetInput{}, err
		}
		input.EquipmentModelID = &id
	}
	if raw := r.PostForm.Get("nameplate_photo_key"); raw != "" {
		key := domain.UploadKey(raw)
		input.NameplatePhotoKey = &key
	}
	return input, nil
}

func formText(r *http.Request, field string) *string {
	value := strings.TrimSpace(r.PostForm.Get(field))
	if value == "" {
		return nil
	}
	return &value
}

func (h fieldHandlers) adminAssetsPage(w http.ResponseWriter, r *http.Request) {
	if err := requireBackOffice(r); err != nil {
		WriteProblem(w, r, err)
		return
	}
	actor := fieldActor(r)
	filter := domain.AssetFilter{Query: r.URL.Query().Get("q"), Limit: 101}
	if err := readFieldCursor(r.URL.Query().Get("cursor"), &filter.Before); err != nil {
		WriteProblem(w, r, err)
		return
	}
	assets, err := h.service.Assets(r.Context(), actor, filter)
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	page := fieldPagedItems(assets, 100, func(a domain.AssetRecord) any { return a.ID })
	next := ""
	if page.NextCursor != nil {
		next = "/admin/assets?" + url.Values{"q": {filter.Query}, "cursor": {*page.NextCursor}}.Encode()
	}
	renderIdentityHTML(w, r, http.StatusOK, fieldPage("Assets", h.creds.CSRF(actor.SessionID.String()), true, adminAssetList(page.Items, filter.Query, next)))
}

func (h fieldHandlers) adminAssetPage(w http.ResponseWriter, r *http.Request) {
	if err := requireBackOffice(r); err != nil {
		WriteProblem(w, r, err)
		return
	}
	h.renderAdminAsset(w, r, http.StatusOK, "")
}

func (h fieldHandlers) renderAdminAsset(w http.ResponseWriter, r *http.Request, status int, message string) {
	asset, err := h.assetByPath(r)
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	csrf := h.creds.CSRF(fieldActor(r).SessionID.String())
	entry := asset.AssetInput
	if message != "" {
		entry.ManufacturerText, entry.ModelText = r.PostForm.Get("manufacturer_text"), r.PostForm.Get("model_text")
		entry.Serial, entry.Refrigerant = formText(r, "serial"), formText(r, "refrigerant")
		entry.Voltage, entry.InstalledOn = formText(r, "voltage"), formText(r, "installed_on")
	}
	renderIdentityHTML(w, r, status, fieldPage("Asset details", csrf, true, adminAssetEditor(asset, entry, csrf, message)))
}

func (h fieldHandlers) updateAdminAsset(w http.ResponseWriter, r *http.Request) {
	if err := requireBackOffice(r); err != nil {
		WriteProblem(w, r, err)
		return
	}
	if err := r.ParseForm(); err != nil {
		WriteProblem(w, r, identityBodyError(err))
		return
	}
	id, err := domain.ParseAssetID(r.PathValue("id"))
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	version, err := strconv.Atoi(r.PostForm.Get("version"))
	if err != nil || version < 1 {
		WriteProblem(w, r, domain.ErrBadRequest)
		return
	}
	key, err := fieldKey(r.PostForm.Get("idempotency_key"))
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	manufacturer, model := strings.TrimSpace(r.PostForm.Get("manufacturer_text")), strings.TrimSpace(r.PostForm.Get("model_text"))
	optional := func(name string) domain.FieldChange[string] {
		return domain.FieldChange[string]{Present: r.PostForm.Has(name), Value: formText(r, name)}
	}
	_, err = h.service.UpdateAsset(r.Context(), fieldActor(r), domain.AssetUpdate{ID: id, Version: version, Key: key,
		ManufacturerText: &manufacturer, ModelText: &model, Serial: optional("serial"), Refrigerant: optional("refrigerant"), Voltage: optional("voltage"), InstalledOn: optional("installed_on")})
	switch {
	case errors.Is(err, domain.ErrConflict):
		h.renderAdminAsset(w, r, http.StatusConflict, "Another unit already uses this serial for this manufacturer. Check the nameplate or find the unit in Assets.")
	case errors.Is(err, domain.ErrVersionMismatch):
		h.renderAdminAsset(w, r, http.StatusPreconditionFailed, "Someone else edited this unit. Compare the latest details with your entries before saving.")
	case errors.Is(err, domain.ErrValidation):
		problem := "Check the nameplate details and try again."
		if bad, ok := errors.AsType[*domain.ValidationError](err); ok && len(bad.Fields) > 0 {
			problem = bad.Fields[0].Message
		}
		h.renderAdminAsset(w, r, http.StatusUnprocessableEntity, problem)
	case err != nil:
		WriteProblem(w, r, err)
	default:
		webIdentityRedirect(w, r, "/admin/assets/"+id.String())
	}
}

func (h fieldHandlers) adminSitesPage(w http.ResponseWriter, r *http.Request) {
	if err := requireBackOffice(r); err != nil {
		WriteProblem(w, r, err)
		return
	}
	actor := fieldActor(r)
	filter := domain.SiteFilter{Query: r.URL.Query().Get("q"), Limit: 101}
	if err := readFieldCursor(r.URL.Query().Get("cursor"), &filter.Before); err != nil {
		WriteProblem(w, r, err)
		return
	}
	items, err := h.service.Sites(r.Context(), actor, filter)
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	csrf := h.creds.CSRF(actor.SessionID.String())
	page := fieldPagedItems(items, 100, func(site domain.SiteRecord) any { return site.ID })
	renderIdentityHTML(w, r, http.StatusOK, fieldPage("Sites", csrf, true, fieldAdminSites(page, filter.Query, csrf)))
}

func (h fieldHandlers) patchSitePage(w http.ResponseWriter, r *http.Request) {
	if err := r.ParseForm(); err != nil {
		WriteProblem(w, r, identityBodyError(err))
		return
	}
	id, err := domain.ParseSiteID(r.PathValue("id"))
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	version, err := strconv.Atoi(r.PostForm.Get("version"))
	if err != nil || version < 1 {
		WriteProblem(w, r, domain.ErrBadRequest)
		return
	}
	key, err := fieldKey(r.PostForm.Get("idempotency_key"))
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	name := r.PostForm.Get("name")
	_, err = h.service.UpdateSite(r.Context(), fieldActor(r), domain.SiteUpdate{
		ID: id, Version: version, Key: key, Name: &name,
		Address: domain.FieldChange[string]{Present: true, Value: formText(r, "address")},
	})
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	webIdentityRedirect(w, r, "/admin/sites")
}

func (h fieldHandlers) createJobSitePage(w http.ResponseWriter, r *http.Request) {
	job, err := h.jobByPath(r)
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	if err := r.ParseForm(); err != nil {
		WriteProblem(w, r, identityBodyError(err))
		return
	}
	siteID, err := domain.ParseSiteID(r.PostForm.Get("site_id"))
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	input := domain.SiteInput{ID: siteID, Name: r.PostForm.Get("name"), Address: formText(r, "address")}
	if _, _, err := h.service.CreateSite(r.Context(), fieldActor(r), input); err != nil {
		WriteProblem(w, r, err)
		return
	}
	webIdentityRedirect(w, r, "/app/jobs/"+job.ID.String()+"/identify")
}

func textValue(value *string) string {
	if value == nil {
		return ""
	}
	return *value
}

func assetOption(asset domain.AssetRecord) string {
	label := asset.ManufacturerText + " " + asset.ModelText + " at " + asset.SiteName
	if asset.Serial != nil {
		label += " · " + *asset.Serial
	}
	return label
}

func nextSitePage(query, cursor string) string {
	return "/admin/sites?" + url.Values{"q": {query}, "cursor": {cursor}}.Encode()
}
