package main

import (
	"context"
	"encoding/hex"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"strings"

	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/store"
)

func parseEmailDelivery(args []string, stderr io.Writer) (operation, error) {
	if len(args) == 0 || (args[0] != "show" && args[0] != "reconcile") {
		return nil, fmt.Errorf("%w: email-delivery requires show or reconcile", badUsage)
	}
	fs := flag.NewFlagSet("email-delivery "+args[0], flag.ContinueOnError)
	fs.SetOutput(stderr)
	reference := fs.String("ref", "", "DuctDelta delivery reference")
	var provider, messageID *string
	if args[0] == "reconcile" {
		provider = fs.String("provider", "", "provider instance that accepted the message")
		messageID = fs.String("message-id", "", "provider receipt confirmed by outbound event evidence")
	}
	if err := fs.Parse(args[1:]); err != nil {
		return nil, err
	}
	if fs.NArg() != 0 || !validDeliveryReference(*reference) {
		return nil, fmt.Errorf("%w: --ref requires a 64-character lowercase hex reference", badUsage)
	}
	if args[0] == "show" {
		return func(ctx context.Context, dsn string, stdout io.Writer) error {
			result, err := store.EmailDeliveryStatus(ctx, dsn, *reference)
			return writeDeliveryReport(stdout, result, err)
		}, nil
	}
	switch *provider {
	case "postmark", "ses", "resend":
	default:
		return nil, fmt.Errorf("%w: choose postmark, ses or resend for --provider", badUsage)
	}
	if *messageID == "" || len(*messageID) > 255 || strings.ContainsFunc(*messageID, func(r rune) bool { return r < '!' || r > '~' }) {
		return nil, fmt.Errorf("%w: --message-id requires a verified provider receipt", badUsage)
	}
	return func(ctx context.Context, dsn string, stdout io.Writer) error {
		result, err := store.ConfirmEmailAcceptance(ctx, dsn, *reference, *provider, *messageID)
		return writeDeliveryReport(stdout, result, err)
	}, nil
}

func validDeliveryReference(value string) bool {
	if len(value) != 64 || value != strings.ToLower(value) {
		return false
	}
	_, err := hex.DecodeString(value)
	return err == nil
}

func writeDeliveryReport(w io.Writer, result domain.EmailDeliveryReport, err error) error {
	if err != nil {
		return err
	}
	return json.NewEncoder(w).Encode(result)
}
