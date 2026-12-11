package web

import (
	"crypto/sha256"
	"embed"
	"fmt"
	"net/http"
)

// Sources: npm htmx.org@2.0.11 and htmx-ext-sse@2.2.4. The adjacent
// licenses are distributed with each release.
//
//go:embed static/*.js static/*.LICENSE
var assets embed.FS

func registerStatic(mux *http.ServeMux) {
	files, _ := assets.ReadDir("static")
	for _, f := range files {
		body, err := assets.ReadFile("static/" + f.Name())
		if err != nil {
			panic(err)
		}
		hash := sha256.Sum256(body)
		version := fmt.Sprintf("%x", hash[:4])
		etag := fmt.Sprintf("\"%x\"", hash)
		mux.HandleFunc("GET /static/"+f.Name(), func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Query().Get("v") == version {
				w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
			} else {
				w.Header().Set("Cache-Control", "no-cache")
			}
			w.Header().Set("ETag", etag)
			if r.Header.Get("If-None-Match") == etag {
				w.WriteHeader(304)
				return
			}
			if f.Name() == "htmx.min.js" || f.Name() == "htmx-ext-sse.js" {
				w.Header().Set("Content-Type", "text/javascript; charset=utf-8")
			} else {
				w.Header().Set("Content-Type", "text/plain; charset=utf-8")
			}
			_, _ = w.Write(body)
		})
	}
}
