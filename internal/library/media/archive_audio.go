package media

import (
	"bytes"
	"encoding/binary"
)

// StripAudioMetadata removes container metadata while preserving the audio
// frames, their offsets and the original sample timings.
func StripAudioMetadata(contentType string, original []byte) ([]byte, error) {
	if _, err := AudioDuration(contentType, original); err != nil {
		return nil, err
	}
	data := bytes.Clone(original)
	if contentType == "audio/wav" {
		current := data[12:]
		for len(current) >= 8 {
			size := uint64(binary.LittleEndian.Uint32(current[4:8]))
			padded := size + size%2
			// AudioDuration already checked every chunk and padded length.
			switch string(current[:4]) {
			case "fmt ":
				clear(current[24 : 8+padded])
			case "data":
			default:
				copy(current[:4], "JUNK")
				clear(current[8 : 8+padded])
			}
			current = current[8+padded:]
		}
		return data, nil
	}
	if len(data) >= 8 && string(data[4:8]) == "ftyp" && !cleanAudioBoxes(data) {
		return nil, ErrInvalidMedia
	}
	return data, nil
}

func cleanAudioBoxes(data []byte) bool {
	return walkBoxFields(data, func(kind, body []byte) bool {
		switch string(kind) {
		case "moov", "trak", "mdia", "minf", "stbl", "edts", "dinf":
			return cleanAudioBoxes(body)
		case "ftyp", "mdat", "mvhd", "tkhd", "elst", "mdhd", "hdlr", "smhd", "dref",
			"stsd", "stts", "ctts", "stsc", "stsz", "stz2", "stco", "co64", "stss", "sbgp", "sgpd":
			// These boxes describe positions, timestamps, or audio data.
			if string(kind) == "hdlr" && len(body) > 24 {
				clear(body[24:])
			}
			return true
		default:
			// Substituting an equal-size free box retains every media offset.
			copy(kind, "free")
			clear(body)
			return true
		}
	})
}
