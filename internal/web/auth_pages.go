package web

import (
	_ "embed"
	"errors"
	"math"
	"net/http"
	"net/url"
	"strconv"
	"time"

	"github.com/a-h/templ"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
)

//go:embed auth.css
var identityCSS string

//go:embed auth.js
var identityScript string

func (h identityHandlers) registerIdentityPages(mux *http.ServeMux, sameOrigin *http.CrossOriginProtection) {
	mux.HandleFunc("GET /static/auth.css", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/css; charset=utf-8")
		_, _ = w.Write([]byte(identityCSS))
	})
	mux.HandleFunc("GET /static/auth.js", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/javascript; charset=utf-8")
		_, _ = w.Write([]byte(identityScript))
	})
	mux.HandleFunc("GET /app/sign-in", h.signInPage)
	mux.Handle("POST /app/sign-in/start", sameOrigin.Handler(http.HandlerFunc(h.startWebEmail)))
	mux.Handle("POST /app/sign-in/verify", sameOrigin.Handler(http.HandlerFunc(h.verifyWebEmail)))
	mux.HandleFunc("POST /app/sign-out", h.signOutPage)
	mux.HandleFunc("GET /app/me", h.devicesPage)
	mux.HandleFunc("POST /app/me/sessions/{id}/revoke", h.revokeDevicePage)
}

type signInPageInput struct {
	Email   string
	Next    string
	Confirm bool
	Message string
}

func (h identityHandlers) signInPage(w http.ResponseWriter, r *http.Request) {
	h.renderSignIn(w, r, http.StatusOK, signInPageInput{
		Email: r.URL.Query().Get("email"), Next: safeNext(r.URL.Query().Get("next")),
	})
}

func (h identityHandlers) startWebEmail(w http.ResponseWriter, r *http.Request) {
	input, err := readSignInForm(r)
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	if err := h.service.RequestCode(r.Context(), input.Email, identityMeta(r)); err != nil {
		h.signInFailure(w, r, err, input)
		return
	}
	input.Confirm = true
	input.Message = "If that address has an account, a code is on its way."
	h.renderSignIn(w, r, http.StatusOK, input)
}

func (h identityHandlers) verifyWebEmail(w http.ResponseWriter, r *http.Request) {
	input, err := readSignInForm(r)
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	input.Confirm = true
	result, err := h.service.VerifyCode(r.Context(), input.Email, r.PostForm.Get("code"), "web", identityMeta(r))
	if err != nil {
		h.signInFailure(w, r, err, input)
		return
	}
	h.setSessionCookie(w, result.Token)
	h.setDeviceCookie(w, result.DeviceProof)
	if input.Next == "" {
		input.Next = "/app/jobs"
		if result.Principal.Role == auth.Lead || result.Principal.Role == auth.Admin {
			input.Next = "/admin"
		}
	}
	webIdentityRedirect(w, r, input.Next)
}

func readSignInForm(r *http.Request) (signInPageInput, error) {
	if err := r.ParseForm(); err != nil {
		return signInPageInput{}, identityBodyError(err)
	}
	next := r.PostForm.Get("next")
	if next == "" {
		next = r.URL.Query().Get("next")
	}
	return signInPageInput{Email: r.PostForm.Get("email"), Next: safeNext(next)}, nil
}

func (h identityHandlers) renderSignIn(w http.ResponseWriter, r *http.Request, status int, input signInPageInput) {
	w.Header().Set("Referrer-Policy", "no-referrer")
	if r.Header.Get("HX-Request") == "true" {
		renderIdentityHTML(w, r, status, signInForm(input))
		return
	}
	renderIdentityHTML(w, r, status, identityPage("Sign in", "", signInForm(input)))
}

func (h identityHandlers) signInFailure(w http.ResponseWriter, r *http.Request, err error, input signInPageInput) {
	switch {
	case errors.Is(err, domain.ErrRateLimited):
		input.Message = "Too many attempts. Wait before trying again."
		if limit, ok := errors.AsType[*domain.RateLimitError](err); ok {
			w.Header().Set("Retry-After", retryAfterSeconds(limit.RetryAfter))
		}
		h.renderSignIn(w, r, http.StatusTooManyRequests, input)
	case errors.Is(err, domain.ErrInvalidCode):
		input.Message = "That code didn't work. Send a new one."
		h.renderSignIn(w, r, http.StatusUnauthorized, input)
	case errors.Is(err, domain.ErrValidation):
		validation, _ := errors.AsType[*domain.ValidationError](err)
		if validation != nil && len(validation.Fields) > 0 {
			input.Message = validation.Fields[0].Message
		}
		h.renderSignIn(w, r, http.StatusUnprocessableEntity, input)
	default:
		WriteProblem(w, r, err)
	}
}

func (h identityHandlers) signOutPage(w http.ResponseWriter, r *http.Request) {
	session, _ := AuthenticatedSession(r.Context())
	if err := h.service.Revoke(r.Context(), session.Principal, session.Principal.SessionID, requestID(r.Context())); err != nil {
		WriteProblem(w, r, err)
		return
	}
	h.setSessionCookie(w, "")
	webIdentityRedirect(w, r, "/app/sign-in")
}

func (h identityHandlers) devicesPage(w http.ResponseWriter, r *http.Request) {
	session, _ := AuthenticatedSession(r.Context())
	items, err := h.service.Devices(r.Context(), session.Principal)
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	csrf := h.credentials.CSRF(session.Principal.SessionID.String())
	renderIdentityHTML(w, r, http.StatusOK, fieldPage("Signed-in devices", csrf, requireBackOffice(r) == nil, deviceList(items, csrf)))
}

func (h identityHandlers) revokeDevicePage(w http.ResponseWriter, r *http.Request) {
	session, _ := AuthenticatedSession(r.Context())
	id, err := domain.ParseAuthSessionID(r.PathValue("id"))
	if err == nil {
		err = h.service.Revoke(r.Context(), session.Principal, id, requestID(r.Context()))
	}
	if err != nil {
		WriteProblem(w, r, err)
		return
	}
	if id == session.Principal.SessionID {
		h.setSessionCookie(w, "")
		webIdentityRedirect(w, r, "/app/sign-in")
		return
	}
	if r.Header.Get("HX-Request") == "true" {
		w.WriteHeader(http.StatusOK)
		return
	}
	webIdentityRedirect(w, r, "/app/me")
}

func webIdentityRedirect(w http.ResponseWriter, r *http.Request, target string) {
	if r.Header.Get("HX-Request") == "true" {
		w.Header().Set("HX-Redirect", target)
		w.WriteHeader(http.StatusOK)
		return
	}
	http.Redirect(w, r, target, http.StatusSeeOther)
}

func renderIdentityHTML(w http.ResponseWriter, r *http.Request, status int, component templ.Component) {
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = component.Render(withCompanyZone(r.Context()), w)
}

func signInNextQuery(next string) string {
	if next == "" {
		return ""
	}
	return "?" + url.Values{"next": {next}}.Encode()
}

func retryAfterSeconds(wait time.Duration) string {
	return strconv.Itoa(max(1, int(math.Ceil(wait.Seconds()))))
}
