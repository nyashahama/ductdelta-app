package library

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"image/png"
	"io"
	"math"
	"strings"
	"time"

	pdfium "github.com/klippa-app/go-pdfium"
	pdferr "github.com/klippa-app/go-pdfium/errors"
	"github.com/klippa-app/go-pdfium/references"
	"github.com/klippa-app/go-pdfium/requests"
	"github.com/klippa-app/go-pdfium/webassembly"
	"github.com/tetratelabs/wazero"
	"github.com/tetratelabs/wazero/api"
	"github.com/tetratelabs/wazero/experimental"
)

const MaxManualPages = 2000

var (
	ErrInvalidPDF   = errors.New("the file is not a valid PDF")
	ErrEncryptedPDF = errors.New("encrypted PDFs are unsupported")
	ErrPDFPageCount = errors.New("manuals must have between 1 and 2,000 pages")
)

type RenderedPage struct {
	Text string
	PNG  []byte
}

type Renderer interface {
	Count(context.Context, io.ReadSeeker, int64) (int, error)
	Render(context.Context, io.ReadSeeker, int64, int) (RenderedPage, error)
}

type PDFium struct{ cache wazero.CompilationCache }

// NewPDFium creates a cache for the worker's isolated PDFium WebAssembly instances.
func NewPDFium() *PDFium       { return &PDFium{cache: wazero.NewCompilationCache()} }
func (p *PDFium) Close() error { return p.cache.Close(context.Background()) }

func (p *PDFium) withDocument(ctx context.Context, reader io.ReadSeeker, size int64, process func(pdfium.Pdfium, references.FPDF_DOCUMENT) error) error {
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	var magic [5]byte
	if _, err := io.ReadFull(reader, magic[:]); err != nil || string(magic[:]) != "%PDF-" {
		return ErrInvalidPDF
	}
	if _, err := reader.Seek(0, io.SeekStart); err != nil {
		return err
	}
	config := wazero.NewRuntimeConfig().WithCoreFeatures(api.CoreFeaturesV2 | experimental.CoreFeaturesExceptionHandling).WithCloseOnContextDone(true).WithMemoryLimitPages(4096).WithCompilationCache(p.cache)
	pool, err := webassembly.Init(webassembly.Config{Context: ctx, MaxTotal: 1, RuntimeConfig: config, FSConfig: wazero.NewFSConfig(), Stdout: io.Discard, Stderr: io.Discard})
	if err != nil {
		return err
	}
	defer func() { _ = pool.Close() }()
	instance, err := pool.GetInstanceWithContext(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = instance.Close() }()
	doc, err := instance.OpenDocument(&requests.OpenDocument{FileReader: reader, FileReaderSize: size})
	if errors.Is(err, pdferr.ErrPassword) || errors.Is(err, pdferr.ErrSecurity) {
		return ErrEncryptedPDF
	}
	if errors.Is(err, pdferr.ErrFormat) || errors.Is(err, pdferr.ErrFile) {
		return ErrInvalidPDF
	}
	if err != nil {
		return err
	}
	security, err := instance.FPDF_GetSecurityHandlerRevision(&requests.FPDF_GetSecurityHandlerRevision{Document: doc.Document})
	if err != nil {
		return err
	}
	if security.SecurityHandlerRevision >= 0 {
		return ErrEncryptedPDF
	}
	return process(instance, doc.Document)
}

func (p *PDFium) Count(ctx context.Context, r io.ReadSeeker, size int64) (int, error) {
	var count int
	err := p.withDocument(ctx, r, size, func(engine pdfium.Pdfium, doc references.FPDF_DOCUMENT) error {
		result, err := engine.FPDF_GetPageCount(&requests.FPDF_GetPageCount{Document: doc})
		if err != nil {
			return err
		}
		count = result.PageCount
		if count < 1 || count > MaxManualPages {
			return ErrPDFPageCount
		}
		return nil
	})
	return count, err
}

func (p *PDFium) Render(ctx context.Context, r io.ReadSeeker, size int64, number int) (RenderedPage, error) {
	var page RenderedPage
	if number < 1 || number > MaxManualPages {
		return page, ErrPDFPageCount
	}
	err := p.withDocument(ctx, r, size, func(engine pdfium.Pdfium, doc references.FPDF_DOCUMENT) error {
		index := requests.Page{ByIndex: &requests.PageByIndex{Document: doc, Index: number - 1}}
		info, err := engine.GetPageSize(&requests.GetPageSize{Page: index})
		if err != nil {
			return err
		}
		width, height := info.Width*150/72, info.Height*150/72
		side := max(width, height)
		if side <= 0 || math.IsInf(side, 0) || math.IsNaN(side) {
			return fmt.Errorf("invalid PDF page size")
		}
		scale := min(1, 1568/side)
		render, err := engine.RenderPageInPixels(&requests.RenderPageInPixels{Page: index, Width: max(1, int(math.Round(width*scale))), Height: max(1, int(math.Round(height*scale)))})
		if err != nil {
			return err
		}
		defer render.Cleanup()
		var out bytes.Buffer
		if err := png.Encode(&out, render.Result.RenderedImage); err != nil {
			return err
		}
		text, err := engine.GetPageText(&requests.GetPageText{Page: index})
		if err != nil {
			return err
		}
		page = RenderedPage{PNG: out.Bytes(), Text: strings.TrimSpace(strings.ReplaceAll(text.Text, "\x00", ""))}
		return nil
	})
	return page, err
}
