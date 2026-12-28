package media

import (
	"bytes"
	"encoding/base64"
	"errors"
	"image"
	"image/color"
	"image/png"
	"testing"
)

func TestPhotoBoundsAndTransparency(t *testing.T) {
	for _, tc := range []struct{ width, height, wantWidth, wantHeight int }{
		{30, 20, 30, 20}, {3136, 128, 1568, 64}, {1, 4000, 1, 1568}, {4000, 1, 1568, 1},
	} {
		src := image.NewNRGBA(image.Rect(0, 0, tc.width, tc.height))
		for i := 3; i < len(src.Pix); i += 4 {
			src.Pix[i] = 128
		}
		var buf bytes.Buffer
		if err := png.Encode(&buf, src); err != nil {
			t.Fatal(err)
		}
		for _, export := range []bool{false, true} {
			process := PreparePhoto
			w, h := tc.wantWidth, tc.wantHeight
			if export {
				process = StripPhotoMetadata
				w, h = tc.width, tc.height
			}
			b, kind, err := process("image/png", buf.Bytes())
			if err != nil || kind != "image/png" {
				t.Fatalf("%+v export %v: %s %v", tc, export, kind, err)
			}
			img, err := png.Decode(bytes.NewReader(b))
			if err != nil {
				t.Fatal(err)
			}
			if img.Bounds() != image.Rect(0, 0, w, h) || color.NRGBAModel.Convert(img.At(0, 0)).(color.NRGBA).A != 128 {
				t.Errorf("expected %dx%d with alpha, got %v, %v", w, h, img.Bounds(), img.At(0, 0))
			}
		}
	}
}

func TestPhotoDisallowsTIFF(t *testing.T) {
	// One gray pixel. Keep TIFF out of the shared image decoder registry as well.
	data, err := base64.StdEncoding.DecodeString("SUkqAAgAAAAJAAABAwABAAAAAQAAAAEBAwABAAAAAQAAAAIBAwABAAAACAAAAAMBAwABAAAAAQAAAAYBAwABAAAAAQAAABEBBAABAAAAegAAABUBAwABAAAAAQAAABYBAwABAAAAAQAAABcBBAABAAAAAQAAAAAAAAAA")
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := image.DecodeConfig(bytes.NewReader(data)); !errors.Is(err, image.ErrFormat) {
		t.Errorf("unexpected TIFF decoder registered: %v", err)
	}
	for _, kind := range []string{"image/tiff", "image/jpeg", "image/png", "image/heic"} {
		for _, process := range []func(string, []byte) ([]byte, string, error){PreparePhoto, StripPhotoMetadata} {
			if b, _, err := process(kind, data); !errors.Is(err, ErrInvalidMedia) || b != nil {
				t.Errorf("unexpected %s result: %d bytes, %v", kind, len(b), err)
			}
		}
	}
}
