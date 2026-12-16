package web

import (
	"context"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"github.com/nyashahama/ductdelta-app/internal/app"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
)

type editingAssets struct {
	app.FieldRepository
	editError error
}

func (f *editingAssets) GetAsset(_ context.Context, _ auth.Principal, id domain.AssetID) (domain.AssetDetail, error) {
	serial := "IN-OFFICE"
	return domain.AssetDetail{AssetRecord: domain.AssetRecord{
		AssetInput: domain.AssetInput{ID: id, ManufacturerText: "Saved make", ModelText: "Saved model", Serial: &serial},
		Version:    7,
	}}, nil
}

func (f *editingAssets) UpdateAsset(context.Context, auth.Principal, domain.AssetUpdate) (domain.AssetRecord, error) {
	return domain.AssetRecord{}, f.editError
}

func TestOfficeAssetCorrectionKeepsEditsOnConflict(t *testing.T) {
	creds, _ := auth.NewCredentials([]byte(strings.Repeat("a", 32)))
	mux := http.NewServeMux()
	f := &editingAssets{}
	RegisterField(mux, app.NewField(f), creds)
	page := "/admin/assets/" + newFieldKey()
	user, _ := domain.ParseUserID(newFieldKey())
	tenant, _ := domain.ParseTenantID(newFieldKey())
	for _, tc := range []struct {
		err     error
		status  int
		message string
	}{
		{domain.ErrConflict, 409, "already uses this serial"},
		{domain.ErrVersionMismatch, 412, "Latest saved details"},
		{domain.ErrValidation, 422, "Check the nameplate"},
		{nil, 303, ""},
	} {
		f.editError = tc.err
		form := url.Values{"version": {"5"}, "idempotency_key": {newFieldKey()},
			"manufacturer_text": {"Printed make"}, "model_text": {"A-100"}, "serial": {"A<B>"}, "voltage": {"220 V"}}
		r := httptest.NewRequest(http.MethodPost, page, strings.NewReader(form.Encode()))
		r.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		r = r.WithContext(context.WithValue(r.Context(), authenticatedKey{}, auth.Session{Principal: auth.Principal{TenantID: tenant, UserID: user, Role: auth.Lead}}))
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, r)
		if w.Code != tc.status {
			t.Fatalf("status %d: %s", w.Code, w.Body)
		}
		if tc.status == 303 {
			if w.Header().Get("Location") != page {
				t.Fatalf("saved to %s", w.Header().Get("Location"))
			}
			continue
		}
		for _, want := range []string{tc.message, `role="alert"`, `value="A&lt;B&gt;"`, `value="220 V"`, "IN-OFFICE", `value="Printed make"`} {
			if !strings.Contains(w.Body.String(), want) {
				t.Fatalf("status %d missing %s", tc.status, want)
			}
		}
	}
}
