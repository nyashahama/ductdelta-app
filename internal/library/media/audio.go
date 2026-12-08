package media

import (
	"encoding/binary"
	"time"
)

const MaxAudioBytes = 20 << 20
const MaxAudioDuration = 120 * time.Second

// AudioDuration checks the container rather than trusting a client duration.
func AudioDuration(contentType string, data []byte) (time.Duration, error) {
	if len(data) > MaxAudioBytes {
		return 0, ErrMediaTooLarge
	}
	var duration time.Duration
	switch contentType {
	case "audio/wav":
		duration = wavDuration(data)
	case "audio/aac":
		if len(data) >= 8 && string(data[4:8]) == "ftyp" {
			duration = mp4Duration(data)
		} else {
			duration = aacDuration(data)
		}
	case "audio/mp4":
		duration = mp4Duration(data)
	}
	if duration <= 0 {
		return 0, ErrInvalidMedia
	}
	if duration > MaxAudioDuration {
		return 0, ErrMediaTooLarge
	}
	return duration, nil
}

func wavDuration(data []byte) time.Duration {
	if len(data) < 12 || string(data[:4]) != "RIFF" || string(data[8:12]) != "WAVE" ||
		uint64(binary.LittleEndian.Uint32(data[4:8]))+8 != uint64(len(data)) {
		return 0
	}
	data = data[12:]
	var rate, align, sound uint64
	for len(data) >= 8 {
		kind := string(data[:4])
		size := uint64(binary.LittleEndian.Uint32(data[4:8]))
		padded := size + size%2
		// #nosec G115 -- the loop condition guarantees at least eight bytes.
		if padded > uint64(len(data)-8) {
			return 0
		}
		chunk := data[8 : 8+size]
		switch kind {
		case "fmt ":
			if len(chunk) < 16 || rate != 0 {
				return 0
			}
			format := binary.LittleEndian.Uint16(chunk)
			if format != 1 && format != 3 {
				return 0
			}
			channels := uint64(binary.LittleEndian.Uint16(chunk[2:]))
			rate = uint64(binary.LittleEndian.Uint32(chunk[4:]))
			declaredBytes := uint64(binary.LittleEndian.Uint32(chunk[8:]))
			align = uint64(binary.LittleEndian.Uint16(chunk[12:]))
			bits := uint64(binary.LittleEndian.Uint16(chunk[14:]))
			if channels < 1 || rate < 1 || align < 1 || bits < 1 || align != channels*((bits+7)/8) || declaredBytes != rate*align {
				return 0
			}
		case "data":
			sound += size
		}
		data = data[8+padded:]
	}
	if len(data) != 0 || align == 0 || sound%align != 0 {
		return 0
	}
	return durationFromTicks(sound/align, rate)
}

func aacDuration(data []byte) time.Duration {
	// Sample rates indexed by the ADTS sampling_frequency_index.
	rates := [...]uint64{96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350}
	var samples, rate uint64
	for len(data) > 0 {
		if len(data) < 7 || data[0] != 0xff || data[1]&0xf6 != 0xf0 {
			return 0
		}
		index := (data[2] >> 2) & 15
		if int(index) >= len(rates) || rate != 0 && rate != rates[index] {
			return 0
		}
		rate = rates[index]
		size := (int(data[3]&3) << 11) | (int(data[4]) << 3) | int(data[5]>>5)
		header := 9
		if data[1]&1 != 0 {
			header = 7
		}
		if size <= header || size > len(data) {
			return 0
		}
		samples += 1024 * (uint64(data[6]&3) + 1)
		data = data[size:]
	}
	return durationFromTicks(samples, rate)
}

func mp4Duration(data []byte) time.Duration {
	if len(data) < 16 || string(data[4:8]) != "ftyp" {
		return 0
	}
	var duration time.Duration
	var media bool
	var audio bool
	ok := walkBoxes(data, func(kind string, box []byte) bool {
		switch kind {
		case "moof":
			// Mobile records ordinary MP4 audio files, not fragmented streams.
			return false
		case "mdat":
			media = media || len(box) > 0
		case "moov":
			return walkBoxes(box, func(kind string, child []byte) bool {
				switch kind {
				case "mvhd":
					d := mp4HeaderDuration(child)
					if d <= 0 {
						return false
					}
					duration = max(duration, d)
				case "trak":
					d, valid := mp4AudioTrack(child)
					if !valid {
						return false
					}
					audio = audio || d > 0
					duration = max(duration, d)
				}
				return true
			})
		}
		return true
	})
	if !ok || !audio || !media {
		return 0
	}
	return duration
}

func mp4AudioTrack(track []byte) (time.Duration, bool) {
	var handler string
	var duration time.Duration
	var rate uint64
	var sampleTicks uint64
	ok := walkBoxes(track, func(kind string, box []byte) bool {
		if kind != "mdia" {
			return true
		}
		return walkBoxes(box, func(kind string, part []byte) bool {
			switch kind {
			case "hdlr":
				if len(part) < 12 {
					return false
				}
				handler = string(part[8:12])
			case "mdhd":
				ticks, r := mp4HeaderTimes(part)
				duration, rate = durationFromTicks(ticks, r), r
			case "minf":
				return walkBoxes(part, func(kind string, box []byte) bool {
					if kind != "stbl" {
						return true
					}
					return walkBoxes(box, func(kind string, table []byte) bool {
						if kind != "stts" {
							return true
						}
						if len(table) < 8 {
							return false
						}
						entries := uint64(binary.BigEndian.Uint32(table[4:8]))
						// #nosec G115 -- the previous check guarantees at least eight bytes.
						if entries > uint64(len(table)-8)/8 {
							return false
						}
						for table = table[8:]; entries > 0; entries, table = entries-1, table[8:] {
							ticks := uint64(binary.BigEndian.Uint32(table[:4])) * uint64(binary.BigEndian.Uint32(table[4:8]))
							if ^uint64(0)-sampleTicks < ticks {
								return false
							}
							sampleTicks += ticks
						}
						return true
					})
				})
			}
			return true
		})
	})
	if !ok {
		return 0, false
	}
	if handler != "soun" {
		return 0, false
	}
	if sampleTicks == 0 || duration == 0 {
		return 0, false
	}
	return max(duration, durationFromTicks(sampleTicks, rate)), true
}

func mp4HeaderDuration(data []byte) time.Duration {
	ticks, rate := mp4HeaderTimes(data)
	return durationFromTicks(ticks, rate)
}

func mp4HeaderTimes(data []byte) (uint64, uint64) {
	switch {
	case len(data) >= 20 && data[0] == 0:
		return uint64(binary.BigEndian.Uint32(data[16:20])), uint64(binary.BigEndian.Uint32(data[12:16]))
	case len(data) >= 32 && data[0] == 1:
		return binary.BigEndian.Uint64(data[24:32]), uint64(binary.BigEndian.Uint32(data[20:24]))
	default:
		return 0, 0
	}
}

func walkBoxes(data []byte, visit func(string, []byte) bool) bool {
	return walkBoxFields(data, func(kind, body []byte) bool { return visit(string(kind), body) })
}

func walkBoxFields(data []byte, visit func([]byte, []byte) bool) bool {
	for len(data) > 0 {
		if len(data) < 8 {
			return false
		}
		size := uint64(binary.BigEndian.Uint32(data))
		header := uint64(8)
		if size == 1 {
			if len(data) < 16 {
				return false
			}
			size, header = binary.BigEndian.Uint64(data[8:16]), 16
		} else if size == 0 {
			size = uint64(len(data))
		}
		if size < header || size > uint64(len(data)) || !visit(data[4:8], data[header:size]) {
			return false
		}
		data = data[size:]
	}
	return true
}

func durationFromTicks(ticks, rate uint64) time.Duration {
	if rate == 0 {
		return 0
	}
	seconds := ticks / rate
	if seconds > uint64(MaxAudioDuration/time.Second) {
		return MaxAudioDuration + time.Second
	}
	// #nosec G115 -- the remainder represents fewer than one billion nanoseconds.
	return time.Duration(seconds)*time.Second + time.Duration((ticks%rate)*uint64(time.Second)/rate)
}
