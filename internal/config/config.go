// Package config reads process configuration from the environment once, at
// start-up, into a typed Config.
package config

import (
	"fmt"
	"time"
)

// Config is the configuration shared by the server and worker commands.
type Config struct {
	// HTTPAddr is the address the server listens on.
	HTTPAddr string
	// ShutdownTimeout bounds how long in-flight work may run after a stop signal.
	ShutdownTimeout time.Duration
}

// Load builds a Config from getenv, typically os.Getenv. Unset values take
// their defaults; malformed values are an error.
func Load(getenv func(string) string) (Config, error) {
	cfg := Config{
		HTTPAddr:        ":8080",
		ShutdownTimeout: 30 * time.Second,
	}
	if v := getenv("HTTP_ADDR"); v != "" {
		cfg.HTTPAddr = v
	}
	if v := getenv("SHUTDOWN_TIMEOUT"); v != "" {
		d, err := time.ParseDuration(v)
		if err != nil || d <= 0 {
			return Config{}, fmt.Errorf("SHUTDOWN_TIMEOUT must be a positive duration such as 30s, got %q", v)
		}
		cfg.ShutdownTimeout = d
	}
	return cfg, nil
}
