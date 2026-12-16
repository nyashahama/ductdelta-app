package web

import (
	"context"
	"net/http"
	"net/url"
	"strconv"

	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
)

func (h fieldHandlers) registerAdminUsers(mux *http.ServeMux) {
	mux.HandleFunc("GET /admin/users", h.adminUsersPage)
	mux.HandleFunc("POST /admin/users", h.inviteUserPage)
	mux.HandleFunc("POST /admin/users/{id}", h.updateUserPage)
}

func isWorkspaceAdmin(ctx context.Context) bool {
	session, _ := AuthenticatedSession(ctx)
	actor := session.Principal
	return auth.Require(actor, auth.ManageUsers, auth.Resource{TenantID: actor.TenantID}) == nil
}

func isOfficeUser(ctx context.Context) bool {
	session, _ := AuthenticatedSession(ctx)
	actor := session.Principal
	return auth.Require(actor, auth.ViewTenantJobs, auth.Resource{TenantID: actor.TenantID}) == nil
}

func (h fieldHandlers) adminUsersPage(w http.ResponseWriter, r *http.Request) {
	var cursor domain.UserID
	if err := readFieldCursor(r.URL.Query().Get("cursor"), &cursor); err != nil {
		WriteProblem(w, r, err)
		return
	}
	const limit = 50
	actor := fieldActor(r)
	items, err := h.features.Identity.Users(r.Context(), actor, cursor, limit+1)
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	page := fieldPagedItems(items, limit, func(user auth.User) any { return user.ID })
	csrf := h.creds.CSRF(actor.SessionID.String())
	renderIdentityHTML(w, r, http.StatusOK, fieldPage("Users", csrf, true, fieldUsers(page, actor.UserID, csrf)))
}

func (h fieldHandlers) inviteUserPage(w http.ResponseWriter, r *http.Request) {
	if err := r.ParseForm(); err != nil {
		WriteProblem(w, r, identityBodyError(err))
		return
	}
	id, err := domain.ParseUserID(r.PostForm.Get("id"))
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	_, _, err = h.features.Identity.Invite(r.Context(), fieldActor(r), auth.Invitation{
		ID: id, Email: r.PostForm.Get("email"), Name: r.PostForm.Get("name"), Role: auth.Role(r.PostForm.Get("role")),
	}, requestID(r.Context()))
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	webIdentityRedirect(w, r, "/admin/users")
}

func (h fieldHandlers) updateUserPage(w http.ResponseWriter, r *http.Request) {
	if err := r.ParseForm(); err != nil {
		WriteProblem(w, r, identityBodyError(err))
		return
	}
	id, err := domain.ParseUserID(r.PathValue("id"))
	version, versionErr := strconv.Atoi(r.PostForm.Get("version"))
	key, keyErr := fieldKey(r.PostForm.Get("idempotency_key"))
	if err != nil || versionErr != nil || keyErr != nil || version < 1 {
		WriteProblem(w, r, domain.ErrBadRequest)
		return
	}
	name, role := r.PostForm.Get("name"), auth.Role(r.PostForm.Get("role"))
	patch := auth.UserPatch{Name: &name, Role: &role}
	if id != fieldActor(r).UserID {
		active := r.PostForm.Get("active") == "yes"
		patch.Active = &active
	}
	_, err = h.features.Identity.Update(r.Context(), fieldActor(r), auth.UserUpdate{
		ID: id, Version: version, IdempotencyKey: key, Patch: patch,
	}, requestID(r.Context()))
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	webIdentityRedirect(w, r, "/admin/users")
}

func fieldUserNext(cursor string) string {
	return "/admin/users?" + url.Values{"cursor": {cursor}}.Encode()
}
