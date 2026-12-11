package voice

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/nyashahama/ductdelta-app/internal/providers/internal/httpcall"
)

type Transcript struct {
	Text       string
	Confidence float64
}
type Transcriber interface {
	Transcribe(context.Context, string, []byte) (Transcript, error)
}
type Deepgram struct {
	endpoint, key string
	client        *http.Client
}

func NewDeepgram(key string) *Deepgram {
	return &Deepgram{endpoint: "https://api.deepgram.com", key: key, client: &http.Client{}}
}

func (d *Deepgram) Transcribe(ctx context.Context, media string, audio []byte) (Transcript, error) {
	if d.key == "" || len(audio) == 0 || len(audio) > 20<<20 {
		return Transcript{}, errors.New("invalid audio or missing transcription credentials")
	}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	params := url.Values{
		"model": {"nova-3"}, "smart_format": {"true"},
		"redact_usage": {"true"}, "mip_opt_out": {"true"},
		"keyterm": {"HVAC", "superheat", "subcooling", "thermistor", "contactor", "Carrier", "Trane", "Daikin"},
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, d.endpoint+"/v1/listen?"+params.Encode(), bytes.NewReader(audio))
	if err != nil {
		return Transcript{}, err
	}
	req.Header.Set("Authorization", "Token "+d.key)
	req.Header.Set("Content-Type", media)
	res, err := httpcall.Do(d.client, req, 2, 100*time.Millisecond)
	if err != nil {
		return Transcript{}, err
	}
	defer func() { _ = res.Body.Close() }()
	if res.StatusCode != 200 {
		return Transcript{}, fmt.Errorf("transcription provider returned HTTP %d", res.StatusCode)
	}
	var payload struct {
		Results struct {
			Channels []struct {
				Alternatives []struct {
					Text       string   `json:"transcript"`
					Confidence *float64 `json:"confidence"`
				}
			}
		}
	}
	if err := json.NewDecoder(io.LimitReader(res.Body, 1<<20)).Decode(&payload); err != nil {
		return Transcript{}, err
	}
	if len(payload.Results.Channels) == 0 || len(payload.Results.Channels[0].Alternatives) == 0 {
		return Transcript{}, errors.New("no transcript returned")
	}
	alt := payload.Results.Channels[0].Alternatives[0]
	text := strings.TrimSpace(alt.Text)
	if text == "" || utf8.RuneCountInString(text) > 4000 || strings.ContainsRune(text, 0) || alt.Confidence == nil || *alt.Confidence < 0 || *alt.Confidence > 1 {
		return Transcript{}, errors.New("invalid transcript")
	}
	return Transcript{Text: text, Confidence: *alt.Confidence}, nil
}
