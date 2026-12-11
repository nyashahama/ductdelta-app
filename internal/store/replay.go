package store

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5"
	"github.com/nyashahama/ductdelta-app/internal/auth"
	"github.com/nyashahama/ductdelta-app/internal/domain"
	"github.com/nyashahama/ductdelta-app/internal/store/db"
)

// ReplayMutation runs inside the caller's authorized tenant transaction.
// Input includes the resource, expected version and business fields. Both the
// successful result and the mutation commit or roll back together.
func ReplayMutation[T any](ctx context.Context, tx pgx.Tx, actor auth.Principal, key domain.IdempotencyKey, operation string, input any, apply func() (T, int, error)) (T, int, error) {
	var zero T
	if key.IsZero() {
		return apply()
	}
	hash, err := requestHash(operation, actor.UserID, input)
	if err != nil {
		return zero, 0, err
	}
	q := db.New(tx)
	if err := q.LockMutation(ctx, actor.TenantID.String()+"/"+key.String()); err != nil {
		return zero, 0, err
	}
	row, err := q.ReadMutation(ctx, pgUUID(key))
	if err == nil {
		if !bytes.Equal(hash[:], row.RequestHash) {
			return zero, 0, domain.ErrIdempotencyMismatch
		}
		var saved T
		if err := json.Unmarshal(row.Response, &saved); err != nil {
			return zero, 0, fmt.Errorf("decode committed mutation: %w", err)
		}
		return saved, int(row.StatusCode), nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return zero, 0, err
	}
	body, status, err := apply()
	if err != nil {
		return zero, 0, err
	}
	if status < 200 || status >= 300 {
		return zero, 0, errors.New("mutation returned a non-success status")
	}
	payload, err := json.Marshal(body)
	if err != nil {
		return zero, 0, err
	}
	err = q.RecordMutation(ctx, db.RecordMutationParams{TenantID: pgUUID(actor.TenantID), Key: pgUUID(key), RequestHash: hash[:], StatusCode: int32(status), Response: payload}) // #nosec G115 -- checked HTTP success range
	return body, status, err
}

func requestHash(operation string, actor domain.UserID, input any) ([32]byte, error) {
	data, err := json.Marshal(input)
	if err != nil {
		return [32]byte{}, fmt.Errorf("encode mutation fingerprint: %w", err)
	}
	return sha256.Sum256(append([]byte(operation+":"+actor.String()+":"), data...)), nil
}
