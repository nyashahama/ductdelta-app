package store

import (
	"crypto/sha256"
	"encoding/json"
	"time"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"
)

type Field struct {
	pool *pgxpool.Pool
}

func NewField(pool *pgxpool.Pool) *Field { return &Field{pool: pool} }

func fieldFingerprint(input any) ([]byte, error) {
	raw, err := json.Marshal(input)
	if err != nil {
		return nil, err
	}
	hash := sha256.Sum256(raw)
	return hash[:], nil
}

func nullableFieldID[T ~[16]byte](id *T) pgtype.UUID {
	if id == nil {
		return pgtype.UUID{}
	}
	return pgUUID(*id)
}

func fieldID[T ~[16]byte](dbID pgtype.UUID) *T {
	if !dbID.Valid {
		return nil
	}
	id := T(dbID.Bytes)
	return &id
}

func fieldText(value *string) pgtype.Text {
	if value == nil {
		return pgtype.Text{}
	}
	return pgtype.Text{String: *value, Valid: true}
}

func nullableFieldText(value pgtype.Text) *string {
	if !value.Valid {
		return nil
	}
	return &value.String
}

func nullableFieldTime(value pgtype.Timestamptz) *time.Time {
	if !value.Valid {
		return nil
	}
	utc := value.Time.UTC()
	return &utc
}
