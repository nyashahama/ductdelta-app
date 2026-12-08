package domain

import "time"

// SourceArchive identifies an original and one immutable archive generation.
type SourceArchive struct {
	ID, Tenant, Key, Kind, ContentType string
	Bytes                              int64
	SHA256                             []byte
	RequestedAt                        time.Time
}

// SourceArchiveReceipt identifies the copy whose contents the operator read back.
type SourceArchiveReceipt struct {
	Destination string
	SHA256      [32]byte
	Observed    bool
}
