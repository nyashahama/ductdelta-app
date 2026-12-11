package config

import (
	"encoding/base64"
	"slices"
	"strings"
	"testing"
	"time"
)

func settings() map[string]string {
	return map[string]string{
		"DATABASE_URL":     "postgres:///ductdelta?user=ductdelta_app",
		"AUTH_CODE_SECRET": strings.Repeat("ab", 32),
	}
}

func load(values map[string]string, role Command) (Config, error) {
	return Load(role, func(key string) string { return values[key] })
}

func TestCommandDefaults(t *testing.T) {
	server, err := load(settings(), Server)
	if err != nil || server.DBMaxConns != 15 || server.DBMinConns != 2 ||
		server.HTTPAddr != ":8080" || server.ShutdownTimeout != 30*time.Second || server.MinMobileAppVersion != "1.0.0" {
		t.Fatalf("server defaults incorrect, err=%v", err)
	}
	values := settings()
	values["EMAIL_PROVIDER"] = "log"
	worker, err := load(values, Worker)
	if err != nil || worker.DBMaxConns != 10 || worker.IngestUseBatch || worker.BlobRegion != "auto" {
		t.Fatalf("worker defaults incorrect, err=%v", err)
	}
	admin, err := load(map[string]string{"DATABASE_OWNER_URL": "postgres:///ductdelta?user=ductdelta_owner"}, Admin)
	if err != nil || admin.DatabaseOwnerURL == "" || admin.DatabaseURL != "" {
		t.Fatalf("admin must only need the owner DSN, err=%v", err)
	}
}

func TestLoadCustomValues(t *testing.T) {
	v := settings()
	v["HTTP_ADDR"] = "127.0.0.1:9000"
	v["SHUTDOWN_TIMEOUT"] = "5s"
	v["DB_MIN_CONNS"] = "0"
	v["DB_MAX_CONNS"] = "20"
	v["TRUSTED_PROXY_CIDRS"] = "192.0.2.0/24, 2001:db8::/32"
	v["AUTH_CODE_SECRET"] = base64.StdEncoding.EncodeToString([]byte(strings.Repeat("Z", 32)))
	c, err := load(v, Server)
	if err != nil || c.HTTPAddr != "127.0.0.1:9000" || c.ShutdownTimeout != 5*time.Second ||
		c.DBMinConns != 0 || c.DBMaxConns != 20 || len(c.TrustedProxyCIDRs) != 2 || !slices.Equal(c.AuthCodeSecret, []byte(strings.Repeat("Z", 32))) {
		t.Fatalf("overrides not applied, err=%v", err)
	}
}

func TestLoadRejectsInvalidSettingsWithoutDisclosingSecrets(t *testing.T) {
	for k, value := range map[string]string{
		"DATABASE_URL": "", "AUTH_CODE_SECRET": "secret-to-redact", "BASE_URL": "https://user:secret-to-redact@example.com/path",
		"HTTP_ADDR": "localhost", "METRICS_ADDR": ":99x", "LOG_LEVEL": "loud", "LOG_FORMAT": "yaml",
		"SHUTDOWN_TIMEOUT": "121s", "DB_MAX_CONNS": "101", "DB_MIN_CONNS": "16", "TRUSTED_PROXY_CIDRS": "192.0.2.3",
		"MIN_MOBILE_APP_VERSION": "v1.04.0", "MAX_CONCURRENT_STEPS_PER_TENANT": "0", "BLOB_ENDPOINT": "file:///tmp",
	} {
		t.Run(k, func(t *testing.T) {
			v := settings()
			v[k] = value
			_, err := load(v, Server)
			if err == nil || !strings.Contains(err.Error(), k) || strings.Contains(err.Error(), "secret-to-redact") {
				t.Fatalf("unexpected error %v", err)
			}
		})
	}
}

func TestWorkerConfiguration(t *testing.T) {
	values := settings()
	values["EMAIL_PROVIDER"] = "resend"
	if _, err := load(values, Worker); err == nil || !strings.Contains(err.Error(), "EMAIL_API_KEY") {
		t.Fatalf("err=%v", err)
	}
	values["EMAIL_PROVIDER"] = "log"
	values["BASE_URL"] = "https://app.example.test"
	if _, err := load(values, Worker); err == nil || !strings.Contains(err.Error(), "EMAIL_PROVIDER") {
		t.Fatalf("err=%v", err)
	}
	values["BASE_URL"] = ""
	values["WORKER_PROFILE"] = "invalid"
	if _, err := load(values, Worker); err == nil || !strings.Contains(err.Error(), "WORKER_PROFILE") {
		t.Fatalf("invalid worker profile: %v", err)
	}
	delete(values, "WORKER_PROFILE")
	values["INGEST_USE_BATCH"] = "maybe"
	if _, err := load(values, Worker); err == nil || !strings.Contains(err.Error(), "INGEST_USE_BATCH") {
		t.Fatalf("err=%v", err)
	}
}

func TestSESMailUsesAWSConfigurationInsteadOfAPIToken(t *testing.T) {
	env := settings()
	env["EMAIL_PROVIDER"] = "ses"
	env["AWS_REGION"] = "eu-west-1"
	env["EMAIL_SES_CONFIGURATION_SET"] = "ductdelta-sends"
	cfg, err := load(env, Worker)
	if err != nil || cfg.EmailSESRegion != "eu-west-1" || cfg.EmailSESConfigurationSet != "ductdelta-sends" || cfg.EmailAPIKey != "" {
		t.Fatalf("SES config = %v, region %q, configuration set %q", err, cfg.EmailSESRegion, cfg.EmailSESConfigurationSet)
	}
	env["EMAIL_PROVIDER"] = "postmark"
	if _, err := load(env, Worker); err == nil || !strings.Contains(err.Error(), "EMAIL_API_KEY") {
		t.Fatalf("Postmark accepted missing server token: %v", err)
	}
}

func TestSyntheticProviderOriginRejectsRemoteOriginsAndLiveKeys(t *testing.T) {
	for _, tc := range []struct {
		name, origin, apiKey string
		wantError            bool
	}{
		{name: "loopback", origin: "http://127.0.0.1:18394"},
		{name: "remote", origin: "https://provider.example.test", wantError: true},
		{name: "hostname", origin: "http://localhost:18394", wantError: true},
		{name: "path", origin: "http://127.0.0.1:18394/v1", wantError: true},
		{name: "missing port", origin: "http://127.0.0.1", wantError: true},
		{name: "Anthropic key", origin: "http://127.0.0.1:18394", apiKey: "ANTHROPIC_API_KEY", wantError: true},
		{name: "Voyage key", origin: "http://127.0.0.1:18394", apiKey: "VOYAGE_API_KEY", wantError: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			values := settings()
			if tc.apiKey != "" {
				values[tc.apiKey] = "secret-to-redact"
			}
			values["SYNTHETIC_PROVIDER_ORIGIN"] = tc.origin
			_, err := load(values, Server)
			if tc.wantError && (err == nil || !strings.Contains(err.Error(), "SYNTHETIC_PROVIDER_ORIGIN") || strings.Contains(err.Error(), "secret-to-redact")) {
				t.Fatalf("unexpected error %v", err)
			}
			if !tc.wantError && err != nil {
				t.Fatal(err)
			}
		})
	}
}
