// Package config validates process configuration at startup.
package config

import (
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/mail"
	"net/netip"
	"net/url"
	"strconv"
	"strings"
	"time"

	"golang.org/x/mod/semver"
)

type Command string

const (
	Server Command = "server"
	Worker Command = "worker"
	Admin  Command = "admin"
	Bench  Command = "bench"
)

type Config struct {
	HTTPAddr, MetricsAddr, BaseURL                                     string
	ShutdownTimeout                                                    time.Duration
	LogFormat                                                          string
	LogLevel                                                           slog.Level
	DatabaseURL, DatabaseOwnerURL                                      string
	DBMinConns, DBMaxConns                                             int32
	AuthCodeSecret                                                     []byte
	TrustedProxyCIDRs                                                  []netip.Prefix
	MinMobileAppVersion                                                string
	MaxConcurrentStepsPerTenant                                        int
	AnthropicAPIKey, VoyageAPIKey, DeepgramAPIKey                      string
	SyntheticProviderOrigin                                            string
	EmailSESRegion, EmailSESConfigurationSet                           string
	EmailProvider, EmailAPIKey, EmailFrom                              string
	BlobEndpoint, BlobRegion, BlobBucket, BlobAccessKey, BlobSecretKey string
	IngestUseBatch, DesignPointWorker                                  bool
}

func (c Config) Logger(w io.Writer) *slog.Logger {
	opts := &slog.HandlerOptions{Level: c.LogLevel}
	if c.LogFormat == "text" {
		return slog.New(slog.NewTextHandler(w, opts))
	}
	return slog.New(slog.NewJSONHandler(w, opts))
}

func ValidVersion(s string) bool {
	core, _, _ := strings.Cut(s, "+")
	core, _, _ = strings.Cut(core, "-")
	return strings.Count(core, ".") == 2 && semver.IsValid("v"+s)
}

type environment struct {
	get  func(string) string
	errs []error
}

func (e *environment) value(key, fallback string) string {
	if v := e.get(key); v != "" {
		return v
	}
	return fallback
}

func (e *environment) check(ok bool, key, rule string) {
	if !ok {
		e.errs = append(e.errs, fmt.Errorf("%s %s", key, rule))
	}
}

func (e *environment) integer(key string, fallback, low, high int) int {
	n, err := strconv.Atoi(e.value(key, strconv.Itoa(fallback)))
	e.check(err == nil && n >= low && n <= high, key, fmt.Sprintf("must be between %d and %d", low, high))
	return n
}

func (e *environment) address(key, fallback string) string {
	s := e.value(key, fallback)
	_, port, err := net.SplitHostPort(s)
	p, perr := strconv.ParseUint(port, 10, 16)
	e.check(err == nil && perr == nil && p > 0, key, "must be host:port")
	return s
}

func (e *environment) required(key string) string {
	s := e.get(key)
	e.check(strings.TrimSpace(s) != "", key, "is required")
	return s
}

func origin(s string) (*url.URL, bool) {
	u, err := url.Parse(s)
	return u, err == nil && (u.Scheme == "https" || u.Scheme == "http") && u.Hostname() != "" && u.User == nil &&
		(u.Path == "" || u.Path == "/") && u.RawQuery == "" && !u.ForceQuery && u.Fragment == "" && !strings.Contains(s, "#")
}

func syntheticProviderOrigin(u *url.URL) bool {
	port, err := strconv.ParseUint(u.Port(), 10, 16)
	return u.Scheme == "http" && u.Hostname() == "127.0.0.1" && port > 0 && err == nil
}

func secret(s string) []byte {
	if b, err := hex.DecodeString(s); err == nil && len(b) >= 32 {
		return b
	}
	for _, enc := range []*base64.Encoding{base64.StdEncoding, base64.RawStdEncoding, base64.URLEncoding, base64.RawURLEncoding} {
		if b, err := enc.DecodeString(s); err == nil && len(b) >= 32 {
			return b
		}
	}
	return nil
}

// Load reads only settings for the given binary. Provider credentials for optional
// features are checked when constructing the corresponding live adapter.
func Load(command Command, getenv func(string) string) (Config, error) {
	e := environment{get: getenv}
	c := Config{LogFormat: e.value("LOG_FORMAT", "json")}
	e.check(c.LogFormat == "json" || c.LogFormat == "text", "LOG_FORMAT", "must be json or text")
	level := e.value("LOG_LEVEL", "info")
	switch level {
	case "debug":
		c.LogLevel = slog.LevelDebug
	case "info":
		c.LogLevel = slog.LevelInfo
	case "warn":
		c.LogLevel = slog.LevelWarn
	case "error":
		c.LogLevel = slog.LevelError
	default:
		e.check(false, "LOG_LEVEL", "must be debug, info, warn or error")
	}
	switch command {
	case Admin:
		c.DatabaseOwnerURL = e.required("DATABASE_OWNER_URL")
	case Bench:
		c.AnthropicAPIKey = getenv("ANTHROPIC_API_KEY")
		c.VoyageAPIKey = getenv("VOYAGE_API_KEY")
	case Worker, Server:
		c.DatabaseURL = e.required("DATABASE_URL")
		c.BaseURL = strings.TrimSuffix(e.value("BASE_URL", "http://localhost:8080"), "/")
		u, valid := origin(c.BaseURL)
		e.check(valid, "BASE_URL", "must be an HTTP(S) origin")
		var err error
		c.ShutdownTimeout, err = time.ParseDuration(e.value("SHUTDOWN_TIMEOUT", "30s"))
		e.check(err == nil && c.ShutdownTimeout >= time.Second && c.ShutdownTimeout <= 120*time.Second, "SHUTDOWN_TIMEOUT", "must be a duration from 1s to 120s")
		maxDefault := 15
		if command == Worker {
			maxDefault = 10
		}
		c.DBMaxConns = int32(e.integer("DB_MAX_CONNS", maxDefault, 2, 100))      // #nosec G115 -- restricted pool budget checked above
		c.DBMinConns = int32(e.integer("DB_MIN_CONNS", 2, 0, int(c.DBMaxConns))) // #nosec G115 -- restricted pool budget checked above
		c.MaxConcurrentStepsPerTenant = e.integer("MAX_CONCURRENT_STEPS_PER_TENANT", 20, 1, 1<<31-1)
		c.MetricsAddr = e.address("METRICS_ADDR", ":9090")
		c.AuthCodeSecret = secret(getenv("AUTH_CODE_SECRET"))
		e.check(len(c.AuthCodeSecret) >= 32, "AUTH_CODE_SECRET", "must encode at least 32 bytes in hex or base64")
		c.AnthropicAPIKey = getenv("ANTHROPIC_API_KEY")
		c.VoyageAPIKey = getenv("VOYAGE_API_KEY")
		c.SyntheticProviderOrigin = getenv("SYNTHETIC_PROVIDER_ORIGIN")
		if c.SyntheticProviderOrigin != "" {
			u, ok := origin(c.SyntheticProviderOrigin)
			e.check(ok && syntheticProviderOrigin(u), "SYNTHETIC_PROVIDER_ORIGIN", "must be an explicit http://127.0.0.1:port origin")
			e.check(c.AnthropicAPIKey == "" && c.VoyageAPIKey == "", "SYNTHETIC_PROVIDER_ORIGIN", "cannot be combined with ANTHROPIC_API_KEY or VOYAGE_API_KEY")
		}
		c.BlobEndpoint = getenv("BLOB_ENDPOINT")
		c.BlobRegion = e.value("BLOB_REGION", "auto")
		c.BlobBucket = getenv("BLOB_BUCKET")
		c.BlobAccessKey = getenv("BLOB_ACCESS_KEY")
		c.BlobSecretKey = getenv("BLOB_SECRET_KEY")
		if c.BlobEndpoint != "" {
			_, ok := origin(c.BlobEndpoint)
			e.check(ok, "BLOB_ENDPOINT", "must be an HTTP(S) origin")
		}
		if command == Server {
			c.HTTPAddr = e.address("HTTP_ADDR", ":8080")
			c.MinMobileAppVersion = e.value("MIN_MOBILE_APP_VERSION", "1.0.0")
			e.check(ValidVersion(c.MinMobileAppVersion), "MIN_MOBILE_APP_VERSION", "must have the form 1.0.0 with optional semver suffixes")
			c.DeepgramAPIKey = getenv("DEEPGRAM_API_KEY")
			if cidrs := getenv("TRUSTED_PROXY_CIDRS"); cidrs != "" {
				for _, s := range strings.Split(cidrs, ",") {
					p, err := netip.ParsePrefix(strings.TrimSpace(s))
					e.check(err == nil, "TRUSTED_PROXY_CIDRS", "must contain only CIDR prefixes")
					c.TrustedProxyCIDRs = append(c.TrustedProxyCIDRs, p.Masked())
				}
			}
		} else {
			profile := e.value("WORKER_PROFILE", "pilot")
			e.check(profile == "pilot" || profile == "design-point", "WORKER_PROFILE", "must be pilot or design-point")
			c.DesignPointWorker = profile == "design-point"
			c.IngestUseBatch, err = strconv.ParseBool(e.value("INGEST_USE_BATCH", "false"))
			e.check(err == nil, "INGEST_USE_BATCH", "must be a boolean")
			c.EmailProvider = e.value("EMAIL_PROVIDER", "resend")
			c.EmailFrom = e.value("EMAIL_FROM", "DuctDelta <no-reply@notify.ductdelta.com>")
			_, err = mail.ParseAddress(c.EmailFrom)
			e.check(err == nil, "EMAIL_FROM", "must be a mail address")
			switch c.EmailProvider {
			case "resend", "postmark":
				c.EmailAPIKey = e.required("EMAIL_API_KEY")
			case "ses":
				// Default AWS config can resolve the region from the selected profile.
				c.EmailSESRegion = e.value("EMAIL_SES_REGION", e.value("AWS_REGION", e.value("AWS_DEFAULT_REGION", "")))
				c.EmailSESConfigurationSet = e.value("EMAIL_SES_CONFIGURATION_SET", "")
			case "log":
				local := valid && (u.Hostname() == "localhost" || net.ParseIP(u.Hostname()).IsLoopback())
				e.check(local, "EMAIL_PROVIDER", "log delivery requires a loopback BASE_URL")
			default:
				e.check(false, "EMAIL_PROVIDER", "must be resend, postmark, ses or log")
			}
		}
	default:
		return Config{}, errors.New("unknown command")
	}
	if err := errors.Join(e.errs...); err != nil {
		return Config{}, err
	}
	return c, nil
}
