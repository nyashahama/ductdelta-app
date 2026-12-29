package media

import (
	"bytes"
	"image"
	"image/color"
	"image/draw"
	"image/jpeg"
	"image/png"
	"os"
	"testing"
)

// The native apps send JPEGs. The photo service also accepts earlier PNG and HEIC files.
func TestFieldPhotoFormats(t *testing.T) {
	photo := image.NewRGBA(image.Rect(0, 0, 1792, 896))
	draw.Draw(photo, photo.Bounds(), image.NewUniform(color.RGBA{21, 85, 185, 255}), image.Point{}, draw.Src)
	var jpg, lossless bytes.Buffer
	if err := jpeg.Encode(&jpg, photo, nil); err != nil {
		t.Fatal(err)
	}
	if err := png.Encode(&lossless, photo); err != nil {
		t.Fatal(err)
	}
	heic, err := os.ReadFile("testdata/solid.heic")
	if err != nil {
		t.Fatal(err)
	}
	for _, item := range []struct {
		format, out   string
		data          []byte
		full, resized image.Point
	}{
		{"jpeg", "jpeg", jpg.Bytes(), image.Pt(1792, 896), image.Pt(1568, 784)},
		{"png", "png", lossless.Bytes(), image.Pt(1792, 896), image.Pt(1568, 784)},
		{"heic", "jpeg", heic, image.Pt(64, 48), image.Pt(64, 48)},
	} {
		for _, export := range []bool{false, true} {
			which, service, dimensions := "prepare", PreparePhoto, item.resized
			if export {
				which, service, dimensions = "export", StripPhotoMetadata, item.full
			}
			t.Run(which+"/"+item.format, func(t *testing.T) {
				out, mime, err := service("image/"+item.format, item.data)
				if err != nil {
					t.Fatal(err)
				}
				result, format, err := image.Decode(bytes.NewReader(out))
				if err != nil {
					t.Fatal(err)
				}
				if mime != "image/"+item.out || format != item.out || result.Bounds().Size() != dimensions {
					t.Fatalf("unexpected output %s %s %v", mime, format, result.Bounds())
				}
				r, g, b, _ := result.At(dimensions.X/2, dimensions.Y/2).RGBA()
				if !(b > g && g > r) {
					t.Fatalf("unexpected color %d %d %d", r, g, b)
				}
				t.Logf("%s %dx%d", mime, dimensions.X, dimensions.Y)
			})
		}
	}
}
