package media

import (
	"bytes"
	"errors"
	"image"
	"image/jpeg"
	"image/png"

	"github.com/disintegration/gift"
	"github.com/disintegration/imageorient"
	"github.com/gen2brain/heic"
)

const MaxPhotoBytes = 15 << 20
const MaxPhotoPixels = 32 << 20
const MaxPhotoEdge = 1568

var (
	ErrInvalidMedia  = errors.New("invalid media")
	ErrMediaTooLarge = errors.New("media exceeds limits")
)

func PreparePhoto(contentType string, original []byte) ([]byte, string, error) {
	return encodePhotoWithoutMetadata(contentType, original, MaxPhotoEdge)
}

// StripPhotoMetadata keeps the source resolution and orientation for an export.
func StripPhotoMetadata(contentType string, original []byte) ([]byte, string, error) {
	return encodePhotoWithoutMetadata(contentType, original, 0)
}

func encodePhotoWithoutMetadata(contentType string, original []byte, maxEdge int) ([]byte, string, error) {
	if len(original) > MaxPhotoBytes {
		return nil, "", ErrMediaTooLarge
	}
	var info image.Config
	var err error
	switch contentType {
	case "image/jpeg":
		info, err = jpeg.DecodeConfig(bytes.NewReader(original))
	case "image/png":
		info, err = png.DecodeConfig(bytes.NewReader(original))
	case "image/heic":
		if len(original) < 12 || string(original[4:8]) != "ftyp" ||
			(string(original[8:12]) != "heic" && string(original[8:12]) != "mif1") {
			return nil, "", ErrInvalidMedia
		}
		info, err = heic.DecodeConfig(bytes.NewReader(original))
	default:
		return nil, "", ErrInvalidMedia
	}
	if err != nil || info.Width < 1 || info.Height < 1 {
		return nil, "", ErrInvalidMedia
	}
	if info.Width > MaxPhotoPixels/info.Height {
		return nil, "", ErrMediaTooLarge
	}

	var photo image.Image
	if contentType == "image/heic" {
		photo, err = heic.Decode(bytes.NewReader(original))
		contentType = "image/jpeg"
	} else if contentType == "image/jpeg" {
		// The JPEG header and pixel limit were checked before reading EXIF.
		photo, _, err = imageorient.Decode(bytes.NewReader(original))
	} else {
		photo, err = png.Decode(bytes.NewReader(original))
	}
	if err != nil {
		return nil, "", ErrInvalidMedia
	}
	w, h := photo.Bounds().Dx(), photo.Bounds().Dy()
	if edge := max(w, h); maxEdge > 0 && edge > maxEdge {
		// Preserve the fit policy, including a one-pixel minimum for narrow crops.
		scale := func(n int) int { return max(1, int(int64(n)*int64(maxEdge)/int64(edge))) }
		dst := image.NewNRGBA(image.Rect(0, 0, scale(w), scale(h)))
		gift.New(gift.Resize(dst.Bounds().Dx(), dst.Bounds().Dy(), gift.LanczosResampling)).Draw(dst, photo)
		photo = dst
	}
	var sanitized bytes.Buffer
	if contentType == "image/png" {
		err = png.Encode(&sanitized, photo)
	} else {
		err = jpeg.Encode(&sanitized, photo, &jpeg.Options{Quality: 90})
	}
	if err != nil {
		return nil, "", ErrInvalidMedia
	}
	// Re-encoding copies pixels only. Source EXIF, GPS, XMP and comments stay out.
	return sanitized.Bytes(), contentType, nil
}
