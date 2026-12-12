package web

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/nyashahama/ductdelta-app/internal/app"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
)

const sessionCookie = "dd_session"

type identityHandlers struct {
	service      *app.Identity
	credentials  *auth.Credentials
	secureCookie bool
}

// RegisterAuth installs the identity endpoints on the server's mux.
func RegisterAuth(mux *http.ServeMux, service *app.Identity, credentials *auth.Credentials, secureCookie bool) {
	h := identityHandlers{service: service, credentials: credentials, secureCookie: secureCookie}
	sameOrigin := http.NewCrossOriginProtection()
	sameOrigin.SetDenyHandler(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		WriteProblem(w, r, domain.ErrForbidden)
	}))
	mux.Handle("POST /v1/auth/email/start", sameOrigin.Handler(http.HandlerFunc(h.startEmail)))
	mux.Handle("POST /v1/auth/email/verify", sameOrigin.Handler(http.HandlerFunc(h.verifyEmail)))
	mux.HandleFunc("POST /v1/auth/sign-out", h.signOut)
	mux.HandleFunc("GET /v1/auth/sessions", h.listDevices)
	mux.HandleFunc("DELETE /v1/auth/sessions/{id}", h.revokeDevice)
	mux.HandleFunc("GET /v1/me", h.me)
	mux.HandleFunc("GET /v1/users", h.listUsers)
	mux.HandleFunc("POST /v1/users", h.inviteUser)
	mux.HandleFunc("PATCH /v1/users/{id}", h.updateUser)
	h.registerIdentityPages(mux, sameOrigin)
}

// deviceCookie holds a browser's proof of an earlier sign-in. It grants no access;
// it only keeps the browser's sign-in requests apart from other people's limits.
const deviceCookie = "dd_device"

func identityMeta(r *http.Request) app.RequestMeta {
	meta := app.RequestMeta{IP: resolvedIP(r), UserAgent: r.UserAgent(), RequestID: requestID(r.Context())}
	if cookie, err := r.Cookie(deviceCookie); err == nil {
		meta.DeviceProof = cookie.Value
	}
	return meta
}

// withDeviceProof prefers a proof sent in the body, as the mobile app does.
func withDeviceProof(meta app.RequestMeta, proof string) app.RequestMeta {
	if proof != "" {
		meta.DeviceProof = proof
	}
	return meta
}

func (h identityHandlers) setDeviceCookie(w http.ResponseWriter, proof string) {
	http.SetCookie(w, &http.Cookie{
		Name: deviceCookie, Value: proof, Path: "/", MaxAge: int(auth.DeviceProofLifetime / time.Second),
		HttpOnly: true, Secure: h.secureCookie, SameSite: http.SameSiteLaxMode,
	})
}

func decodeIdentityBody(r *http.Request, out any) error {
	media, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || media != "application/json" {
		return domain.ErrBadRequest
	}
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	// A top-level null is not an object. Decode through a pointer so it can be
	// distinguished from an object with optional fields missing.
	target := out
	if err := decoder.Decode(&target); err != nil {
		return identityBodyError(err)
	}
	if target == nil {
		return domain.ErrBadRequest
	}
	var extra json.RawMessage
	if err := decoder.Decode(&extra); !errors.Is(err, io.EOF) {
		return identityBodyError(err)
	}
	return nil
}

func identityBodyError(err error) error {
	if _, ok := errors.AsType[*http.MaxBytesError](err); ok {
		return err
	}
	return domain.ErrBadRequest
}

func identityJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

func (h identityHandlers) startEmail(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Email       string `json:"email"`
		DeviceProof string `json:"device_proof"`
	}
	if err := decodeIdentityBody(r, &input); err != nil {
		WriteProblem(w, r, err)
		return
	}
	if err := h.service.RequestCode(r.Context(), input.Email, withDeviceProof(identityMeta(r), input.DeviceProof)); err != nil {
		WriteProblem(w, r, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusAccepted)
}

func (h identityHandlers) verifyEmail(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Email       string `json:"email"`
		Code        string `json:"code"`
		Client      string `json:"client"`
		DeviceProof string `json:"device_proof"`
	}
	if err := decodeIdentityBody(r, &input); err != nil {
		WriteProblem(w, r, err)
		return
	}
	result, err := h.service.VerifyCode(r.Context(), input.Email, input.Code, input.Client, withDeviceProof(identityMeta(r), input.DeviceProof))
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	response := struct {
		auth.Profile
		ExpiresAt   time.Time `json:"expires_at"`
		Token       string    `json:"token,omitempty"`
		DeviceProof string    `json:"device_proof,omitempty"`
	}{Profile: result.Profile, ExpiresAt: result.ExpiresAt.UTC()}
	if input.Client == "web" {
		h.setSessionCookie(w, result.Token)
		h.setDeviceCookie(w, result.DeviceProof)
		w.Header().Set("X-CSRF-Token", h.credentials.CSRF(result.Principal.SessionID.String()))
	} else {
		response.Token = result.Token
		response.DeviceProof = result.DeviceProof
	}
	identityJSON(w, http.StatusOK, response)
}

func (h identityHandlers) setSessionCookie(w http.ResponseWriter, token string) {
	maxAge := 7 * 24 * 60 * 60
	if token == "" {
		maxAge = -1
	}
	http.SetCookie(w, &http.Cookie{
		Name: sessionCookie, Value: token, Path: "/", MaxAge: maxAge,
		HttpOnly: true, Secure: h.secureCookie, SameSite: http.SameSiteLaxMode,
	})
}

func (h identityHandlers) signOut(w http.ResponseWriter, r *http.Request) {
	session, _ := AuthenticatedSession(r.Context())
	if err := h.service.Revoke(r.Context(), session.Principal, session.Principal.SessionID, requestID(r.Context())); err != nil {
		WriteProblem(w, r, err)
		return
	}
	if session.Principal.Kind == auth.Cookie {
		h.setSessionCookie(w, "")
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h identityHandlers) listDevices(w http.ResponseWriter, r *http.Request) {
	session, _ := AuthenticatedSession(r.Context())
	items, err := h.service.Devices(r.Context(), session.Principal)
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	identityJSON(w, http.StatusOK, struct {
		Items []auth.Device `json:"items"`
	}{items})
}

func (h identityHandlers) revokeDevice(w http.ResponseWriter, r *http.Request) {
	session, _ := AuthenticatedSession(r.Context())
	id, err := domain.ParseAuthSessionID(r.PathValue("id"))
	if err == nil {
		err = h.service.Revoke(r.Context(), session.Principal, id, requestID(r.Context()))
	}
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	if session.Principal.Kind == auth.Cookie && id == session.Principal.SessionID {
		h.setSessionCookie(w, "")
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h identityHandlers) me(w http.ResponseWriter, r *http.Request) {
	session, ok := AuthenticatedSession(r.Context())
	if !ok {
		WriteProblem(w, r, domain.ErrUnauthenticated)
		return
	}
	if session.Principal.Kind == auth.Cookie {
		w.Header().Set("X-CSRF-Token", h.credentials.CSRF(session.Principal.SessionID.String()))
		identityJSON(w, http.StatusOK, session.Profile)
		return
	}
	identityJSON(w, http.StatusOK, struct {
		auth.Profile
		ExpiresAt time.Time `json:"expires_at"`
	}{Profile: session.Profile, ExpiresAt: session.ExpiresAt.UTC()})
}

func (h identityHandlers) listUsers(w http.ResponseWriter, r *http.Request) {
	session, _ := AuthenticatedSession(r.Context())
	var before domain.UserID
	query := r.URL.Query()
	limit := 50
	if raw := query.Get("limit"); raw != "" {
		n, err := strconv.Atoi(raw)
		if err != nil || n < 1 || n > 100 {
			WriteProblem(w, r, domain.ErrBadRequest)
			return
		}
		limit = n
	}
	if cursor := query.Get("cursor"); cursor != "" {
		raw, err := base64.RawURLEncoding.Strict().DecodeString(cursor)
		if err == nil {
			before, err = domain.ParseUserID(string(raw))
		}
		if err != nil {
			WriteProblem(w, r, domain.ErrBadRequest)
			return
		}
	}
	items, err := h.service.Users(r.Context(), session.Principal, before, limit+1)
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	var next *string
	if len(items) > limit {
		cursor := base64.RawURLEncoding.EncodeToString([]byte(items[limit-1].ID.String()))
		next = &cursor
		items = items[:limit]
	}
	identityJSON(w, http.StatusOK, struct {
		Items      []auth.User `json:"items"`
		NextCursor *string     `json:"next_cursor"`
	}{Items: items, NextCursor: next})
}

func (h identityHandlers) inviteUser(w http.ResponseWriter, r *http.Request) {
	session, _ := AuthenticatedSession(r.Context())
	var input auth.Invitation
	if err := decodeIdentityBody(r, &input); err != nil {
		WriteProblem(w, r, err)
		return
	}
	user, created, err := h.service.Invite(r.Context(), session.Principal, input, requestID(r.Context()))
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	status := http.StatusOK
	if created {
		status = http.StatusCreated
	}
	identityJSON(w, status, user)
}

func (h identityHandlers) updateUser(w http.ResponseWriter, r *http.Request) {
	session, _ := AuthenticatedSession(r.Context())
	input, err := parseUserUpdate(r)
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	user, err := h.service.Update(r.Context(), session.Principal, input, requestID(r.Context()))
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	identityJSON(w, http.StatusOK, user)
}

func parseUserUpdate(r *http.Request) (auth.UserUpdate, error) {
	var input auth.UserUpdate
	var err error
	if input.ID, err = domain.ParseUserID(r.PathValue("id")); err != nil {
		return input, err
	}
	if key := r.Header.Get("Idempotency-Key"); key != "" {
		input.IdempotencyKey, err = domain.ParseIdempotencyKey(key)
		if err != nil || input.IdempotencyKey.String()[14] != '7' {
			return input, domain.ErrBadRequest
		}
	}
	ifMatch := r.Header.Get("If-Match")
	if len(ifMatch) < 3 || ifMatch[0] != '"' || ifMatch[len(ifMatch)-1] != '"' {
		return input, domain.ErrBadRequest
	}
	rawVersion := ifMatch[1 : len(ifMatch)-1]
	input.Version, err = strconv.Atoi(rawVersion)
	if err != nil || input.Version < 1 || strings.IndexFunc(rawVersion, func(c rune) bool { return c < '0' || c > '9' }) != -1 {
		return input, domain.ErrBadRequest
	}
	err = decodeIdentityBody(r, &input.Patch)
	return input, err
}
