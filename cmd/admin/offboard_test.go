package main

import (
	"io"
	"testing"
)

func TestOffboardRequiresAnExactConfirmationArgument(t *testing.T) {
	if _, err := parseOffboard([]string{"--tenant-id", "0190a000-0000-7000-8000-000000000001"}, io.Discard, func(string) string { return "" }); err == nil {
		t.Fatal("accepted an offboarding command without the confirmation argument")
	}
}
