package media

import (
	"bytes"
	"encoding/binary"
	"errors"
	"image"
	"image/jpeg"
	"testing"
	"time"
)

func TestPhotoRemovesPrivateMetadataAndAppliesOrientation(t *testing.T) {
	var photo bytes.Buffer
	if err := jpeg.Encode(&photo, image.NewRGBA(image.Rect(0, 0, 8, 3)), nil); err != nil {
		t.Fatal(err)
	}
	// EXIF TIFF little-endian with Orientation=6 (90 degrees clockwise).
	exif := append([]byte("Exif\x00\x00"), []byte{0x49, 0x49, 0x2a, 0, 8, 0, 0, 0, 1, 0, 0x12, 1, 3, 0, 1, 0, 0, 0, 6, 0, 0, 0, 0, 0, 0, 0}...)
	exif = append(exif, []byte("synthetic GPS metadata")...)
	file := append([]byte{0xff, 0xd8, 0xff, 0xe1, 0, byte(len(exif) + 2)}, exif...)
	file = append(file, photo.Bytes()[2:]...)
	got, typ, err := PreparePhoto("image/jpeg", file)
	if err != nil || typ != "image/jpeg" || bytes.Contains(got, []byte("Exif")) || bytes.Contains(got, []byte("synthetic GPS metadata")) {
		t.Fatalf("sanitized photo content type %q, error %v", typ, err)
	}
	size, err := jpeg.DecodeConfig(bytes.NewReader(got))
	if err != nil || size.Width != 3 || size.Height != 8 {
		t.Fatalf("oriented dimensions = %dx%d, %v", size.Width, size.Height, err)
	}
}
func TestMediaChecksActualTypeAndDuration(t *testing.T) {
	if _, _, err := PreparePhoto("image/png", []byte("not an image")); !errors.Is(err, ErrInvalidMedia) {
		t.Fatalf("invalid image = %v", err)
	}
	file := func(seconds uint32) []byte {
		const rate = 8000
		b := make([]byte, 44+seconds*rate)
		copy(b, "RIFF")
		binary.LittleEndian.PutUint32(b[4:], 36+seconds*rate)
		copy(b[8:], "WAVEfmt ")
		binary.LittleEndian.PutUint32(b[16:], 16)
		binary.LittleEndian.PutUint16(b[20:], 1)
		binary.LittleEndian.PutUint16(b[22:], 1)
		binary.LittleEndian.PutUint32(b[24:], rate)
		binary.LittleEndian.PutUint32(b[28:], rate)
		binary.LittleEndian.PutUint16(b[32:], 1)
		binary.LittleEndian.PutUint16(b[34:], 8)
		copy(b[36:], "data")
		binary.LittleEndian.PutUint32(b[40:], seconds*rate)
		return b
	}
	if d, err := AudioDuration("audio/wav", file(120)); err != nil || d != 120*time.Second {
		t.Fatalf("WAV duration = %s, %v", d, err)
	}
	if _, err := AudioDuration("audio/wav", file(121)); !errors.Is(err, ErrMediaTooLarge) {
		t.Fatalf("accepted audio over limit: %v", err)
	}
	if _, err := AudioDuration("audio/mp4", file(1)); !errors.Is(err, ErrInvalidMedia) {
		t.Fatalf("accepted wrong audio container: %v", err)
	}
}
