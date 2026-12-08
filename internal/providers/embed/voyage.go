package embed

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/nyashahama/ductdelta-app/internal/providers/internal/httpcall"
)

const (
	Query      = "query"
	Document   = "document"
	Dimensions = 1024
)

type Voyage struct {
	endpoint, key string
	client        *http.Client
}

type embeddingRequest struct {
	Input      string `json:"input"`
	Model      string `json:"model"`
	InputType  string `json:"input_type"`
	Dimensions int    `json:"output_dimension"`
}

func NewVoyage(endpoint, apiKey string, client *http.Client) (*Voyage, error) {
	if endpoint == "" {
		endpoint = "https://api.voyageai.com"
	}
	u, err := url.Parse(endpoint)
	if err != nil || u.Host == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" ||
		(u.Scheme != "http" && u.Scheme != "https") || apiKey == "" {
		return nil, fmt.Errorf("invalid Voyage connection settings")
	}
	if client == nil {
		client = &http.Client{}
	}
	return &Voyage{endpoint: strings.TrimRight(endpoint, "/") + "/v1/embeddings", key: apiKey, client: client}, nil
}

func (v *Voyage) Embed(ctx context.Context, text, inputType string) ([]float32, error) {
	if strings.TrimSpace(text) == "" || (inputType != Query && inputType != Document) {
		return nil, fmt.Errorf("invalid Voyage input")
	}
	budget, backoff := 10*time.Second, 100*time.Millisecond
	if inputType == Query {
		// Leave time for PostgreSQL and the text-only fallback. This child
		// deadline must not cancel the caller's search.
		budget, backoff = 500*time.Millisecond, 25*time.Millisecond
	}
	ctx, cancel := context.WithTimeout(ctx, budget)
	defer cancel()
	payload, err := json.Marshal(embeddingRequest{Input: text, Model: "voyage-3-large", InputType: inputType, Dimensions: Dimensions})
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, v.endpoint, bytes.NewReader(payload))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+v.key)
	req.Header.Set("Content-Type", "application/json")
	response, err := httpcall.Do(v.client, req, 3, backoff)
	if err != nil {
		return nil, err
	}
	defer func() { _ = response.Body.Close() }()
	if response.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("Voyage returned HTTP %d", response.StatusCode)
	}
	var result struct {
		Data []struct {
			Embedding []float32 `json:"embedding"`
			Index     int       `json:"index"`
		} `json:"data"`
	}
	if err := json.NewDecoder(io.LimitReader(response.Body, 128<<10)).Decode(&result); err != nil {
		return nil, fmt.Errorf("decode Voyage embedding: %w", err)
	}
	if len(result.Data) != 1 || result.Data[0].Index != 0 || len(result.Data[0].Embedding) != Dimensions {
		return nil, fmt.Errorf("Voyage returned incompatible dimensions")
	}
	vector := result.Data[0].Embedding
	var magnitude float64
	for _, value := range vector {
		magnitude += float64(value) * float64(value)
	}
	if magnitude == 0 || math.IsNaN(magnitude) || math.IsInf(magnitude, 0) {
		return nil, fmt.Errorf("Voyage returned an invalid vector")
	}
	return vector, nil
}
