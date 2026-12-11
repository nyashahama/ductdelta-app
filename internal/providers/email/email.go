package email

import (
	"bytes"
	"context"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	htemplate "html/template"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"strings"
	ttemplate "text/template"

	"github.com/nyashahama/ductdelta-app/internal/domain"
)

//go:embed templates/*
var templates embed.FS
var htmlTemplates = htemplate.Must(htemplate.ParseFS(templates, "templates/*.html"))
var textTemplates = ttemplate.Must(ttemplate.ParseFS(templates, "templates/*.txt"))

type Body struct{ Subject, Text, HTML string }

func Render(baseURL string, m domain.EmailMessage) (Body, error) {
	var body Body
	v := map[string]string{}
	for k, s := range m.Vars {
		v[k] = s
	}
	switch m.Template {
	case "sign_in_code":
		if len(v["Code"]) != 6 || strings.Trim(v["Code"], "0123456789") != "" {
			return Body{}, errors.New("invalid email code")
		}
		body.Subject = "Your DuctDelta sign-in code: " + v["Code"]
	case "user_invite":
		if v["TenantName"] == "" || v["Role"] == "" {
			return Body{}, errors.New("incomplete invitation")
		}
		body.Subject = "You've been invited to " + v["TenantName"] + " on DuctDelta"
		v["Link"] = baseURL + "/app/sign-in?" + url.Values{"email": {m.To}}.Encode()
	case "export_ready":
		id, err := domain.ParseExportID(v["ExportID"])
		if err != nil {
			return Body{}, err
		}
		v["Link"] = baseURL + "/admin/exports/" + id.String()
		body.Subject = "Your DuctDelta data export is ready"
	default:
		return Body{}, errors.New("unknown email template")
	}
	if strings.ContainsAny(body.Subject, "\r\n") {
		return Body{}, errors.New("invalid subject")
	}
	var html, text bytes.Buffer
	if err := htmlTemplates.ExecuteTemplate(&html, m.Template+".html", v); err != nil {
		return Body{}, err
	}
	if err := textTemplates.ExecuteTemplate(&text, m.Template+".txt", v); err != nil {
		return Body{}, err
	}
	body.HTML, body.Text = html.String(), text.String()
	return body, nil
}

type Sender interface {
	Send(context.Context, domain.EmailMessage, Body) error
}

func NewSender(provider, key, from string, log *slog.Logger) (Sender, error) {
	switch provider {
	case "resend":
		return &resendSender{sendHTTPClient(), "https://api.resend.com/emails", key, from}, nil
	case "postmark":
		return &postmarkSender{sendHTTPClient(), "https://api.postmarkapp.com/email", key, from}, nil
	case "log":
		return localSender{log}, nil
	default:
		return nil, fmt.Errorf("unsupported email transport for EMAIL_PROVIDER %q", provider)
	}
}

// The log adapter is enabled only with a local origin in config. The code is
// delivered to the developer at their terminal, never via production access logs.
type localSender struct{ log *slog.Logger }

func (s localSender) Send(_ context.Context, m domain.EmailMessage, b Body) error {
	s.log.Info("local email", "to", m.To, "text", b.Text)
	return nil
}

type resendSender struct {
	client              *http.Client
	endpoint, key, from string
}

func (s *resendSender) Send(ctx context.Context, m domain.EmailMessage, b Body) error {
	_, err := s.SendReceipt(ctx, m, b)
	return err
}

func (s *resendSender) SendReceipt(ctx context.Context, m domain.EmailMessage, b Body) (string, error) {
	payload, err := json.Marshal(map[string]any{"from": s.from, "to": []string{m.To}, "subject": b.Subject, "text": b.Text, "html": b.HTML})
	if err != nil {
		return "", err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, s.endpoint, bytes.NewReader(payload))
	if err != nil {
		return "", err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+s.key)
	req.Header.Set("Idempotency-Key", m.IdempotencyKey)
	resp, err := s.client.Do(req)
	if err != nil {
		return "", providerTransportFailure(err)
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return "", providerHTTPFailure(resp.StatusCode)
	}
	var ack struct {
		ID string `json:"id"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 8192)).Decode(&ack); err != nil {
		return "", fmt.Errorf("%w: Resend acknowledgement is incomplete", ErrAmbiguousSend)
	}
	if err := validateReceipt(ack.ID); err != nil {
		return "", err
	}
	return ack.ID, nil
}
