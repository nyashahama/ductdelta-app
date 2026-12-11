package library

import (
	"bytes"
	"image/png"
	"strings"
	"testing"

	"github.com/nyashahama/ductdelta-app/internal/testkit"
)

func TestPDFiumRendersSyntheticManual(t *testing.T) {
	source := testkit.SyntheticManual()
	renderer := NewPDFium()
	t.Cleanup(func() { _ = renderer.Close() })
	if count, err := renderer.Count(t.Context(), bytes.NewReader(source), int64(len(source))); err != nil || count != 1 {
		t.Fatalf("page count %d, %v", count, err)
	}
	page, err := renderer.Render(t.Context(), bytes.NewReader(source), int64(len(source)), 1)
	if err != nil {
		t.Fatal(err)
	}
	info, err := png.DecodeConfig(bytes.NewReader(page.PNG))
	if err != nil || max(info.Width, info.Height) != 1568 || !strings.Contains(page.Text, "Synthetic duct manual") {
		t.Fatalf("PNG %dx%d, extracted text %q, error %v", info.Width, info.Height, page.Text, err)
	}
	if _, err := renderer.Count(t.Context(), strings.NewReader("Not a PDF"), 9); err == nil {
		t.Fatal("renderer accepted a non-PDF")
	}
}
