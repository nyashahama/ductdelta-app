// Package observe exposes process metrics on the internal monitoring listener.
package observe

import (
	"errors"
	"log/slog"
	"net"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/promhttp"
)

var registry = prometheus.NewRegistry()
var requests = prometheus.NewCounterVec(prometheus.CounterOpts{Name: "ductdelta_http_requests_total", Help: "Completed HTTP requests."}, []string{"route", "method", "status_class"})
var duration = prometheus.NewHistogramVec(prometheus.HistogramOpts{Name: "ductdelta_http_duration_seconds", Help: "HTTP handler duration in seconds.", Buckets: []float64{.01, .05, .1, .2, .3, .5, .8, 1.5, 3, 10, 30, 120}}, []string{"route"})
var steps = prometheus.NewHistogramVec(prometheus.HistogramOpts{Name: "ductdelta_step_generation_duration_seconds", Help: "Diagnostic generation duration.", Buckets: []float64{.2, .5, 1, 3, 5, 10, 20, 30, 60, 120}}, []string{"outcome"})
var safety = prometheus.NewCounterVec(prometheus.CounterOpts{Name: "ductdelta_step_safety_actions_total", Help: "Actions taken by the deterministic step validator."}, []string{"action"})
var calls = prometheus.NewCounterVec(prometheus.CounterOpts{Name: "ductdelta_llm_calls_total", Help: "Provider calls with recorded usage."}, []string{"purpose", "model", "outcome"})
var costs = prometheus.NewCounterVec(prometheus.CounterOpts{Name: "ductdelta_llm_cost_usd_total", Help: "Recorded provider spend in US dollars."}, []string{"purpose", "model"})
var jobs = prometheus.NewCounterVec(prometheus.CounterOpts{Name: "ductdelta_river_jobs_total", Help: "River job state transitions observed by this worker."}, []string{"kind", "state"})
var oldest = prometheus.NewGaugeVec(prometheus.GaugeOpts{Name: "ductdelta_river_queue_oldest_seconds", Help: "Age of the oldest runnable job per queue."}, []string{"queue"})
var librarySearches = prometheus.NewCounterVec(prometheus.CounterOpts{Name: "ductdelta_library_searches_total", Help: "Completed library rankings by retrieval mode."}, []string{"mode"})
var budgetWarnings = prometheus.NewCounter(prometheus.CounterOpts{Name: "ductdelta_model_budget_warnings_total", Help: "Tenant-local days reaching eighty percent of the model budget."})
var leases = prometheus.NewCounter(prometheus.CounterOpts{Name: "ductdelta_pending_leases_expired_total", Help: "Expired step leases taken over by this process."})
var streams = prometheus.NewGauge(prometheus.GaugeOpts{Name: "ductdelta_sse_streams_active", Help: "Open diagnosis streams."})
var storageUsed = prometheus.NewGauge(prometheus.GaugeOpts{Name: "ductdelta_storage_used_percent", Help: "Last recorded database volume usage."})
var storageAge = prometheus.NewGauge(prometheus.GaugeOpts{Name: "ductdelta_storage_observation_age_seconds", Help: "Age of the last recorded database volume usage."})

func init() {
	registry.MustRegister(requests, duration, steps, safety, calls, costs, jobs, oldest, leases, streams, budgetWarnings, librarySearches, storageUsed, storageAge)
}
func HTTP(pattern, method string, status int, elapsed time.Duration) {
	if _, path, ok := strings.Cut(pattern, " "); ok {
		pattern = path
	}
	if pattern == "" {
		pattern = "unmatched"
	}
	switch method {
	case "GET", "HEAD", "POST", "PATCH", "DELETE", "PUT", "OPTIONS":
	default:
		method = "OTHER"
	}
	requests.WithLabelValues(pattern, method, strconv.Itoa(status/100)+"xx").Inc()
	duration.WithLabelValues(pattern).Observe(elapsed.Seconds())
}
func Step(outcome string, elapsed time.Duration) {
	steps.WithLabelValues(outcome).Observe(elapsed.Seconds())
}
func LibrarySearch(usedVector bool) {
	mode := "text"
	if usedVector {
		mode = "hybrid"
	}
	librarySearches.WithLabelValues(mode).Inc()
}

func Safety(action string) { safety.WithLabelValues(action).Inc() }
func Stream() func()       { streams.Inc(); return streams.Dec }
func BudgetWarning()       { budgetWarnings.Inc() }
func Lease()               { leases.Inc() }
func Model(purpose, model, stop string, cost float64) {
	// Group unknown provider model names. Customer-supplied text never becomes a label.
	switch model {
	case "claude-opus-5-5", "claude-haiku-5-5", "claude-sonnet-5-5":
	default:
		model = "other"
	}
	outcome := "success"
	switch stop {
	case "refusal", "max_tokens", "error":
		outcome = stop
	}
	calls.WithLabelValues(purpose, model, outcome).Inc()
	if cost >= 0 {
		costs.WithLabelValues(purpose, model).Add(cost)
	}
}
func RiverJob(kind, state string) {
	switch kind {
	case "manual_batch_tenant_cycle", "manual_batch_cycle", "ingest_document", "process_page", "finish_document", "embed_page", "delete_document_objects",
		"send_email", "run_import", "run_export", "expire_exports", "label_outcomes", "sweep_pending_steps",
		"abandon_idle_sessions", "sweep_unreferenced_uploads", "cleanup_auth", "cleanup_audio_blobs",
		"anonymize_deactivated_users", "purge_old_logs":
	default:
		kind = "other"
	}
	jobs.WithLabelValues(kind, state).Inc()
}
func QueueAge(queue string, seconds float64) { oldest.WithLabelValues(queue).Set(seconds) }

// StorageReading publishes the reading that decides whether ingestion pauses.
// A high reading stays in force until a newer one arrives, so alert on its age.
func StorageReading(usedPercent float64, age time.Duration) {
	storageUsed.Set(usedPercent)
	storageAge.Set(age.Seconds())
}
func Handler() http.Handler { return promhttp.HandlerFor(registry, promhttp.HandlerOpts{}) }
func Listen(addr string, log *slog.Logger) (func(), error) {
	if addr == "" {
		return func() {}, nil
	}
	l, err := net.Listen("tcp", addr)
	if err != nil {
		return nil, err
	}
	mux := http.NewServeMux()
	mux.Handle("GET /metrics", Handler())
	server := &http.Server{Handler: mux, ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 10 * time.Second, WriteTimeout: 10 * time.Second, IdleTimeout: 30 * time.Second}
	done := make(chan struct{})
	go func() {
		defer close(done)
		if err := server.Serve(l); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Error("metrics server stopped", "error", err)
		}
	}()
	return func() { _ = server.Close(); <-done }, nil
}
