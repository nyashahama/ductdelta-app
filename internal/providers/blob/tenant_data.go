package blob

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"strings"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/aws-sdk-go-v2/service/s3/types"
	"github.com/nyashahama/ductdelta-app/internal/domain"
)

type ArchiveStore interface {
	Store
	UploadStream(context.Context, string, string, io.Reader) error
}

// UploadStream uses multipart upload with one bounded buffer and aborts any
// incomplete upload. The final object only appears after all parts succeed.
func (s *S3) UploadStream(ctx context.Context, key, contentType string, source io.Reader) (result error) {
	bucket, object := aws.String(s.bucket), aws.String(key)
	begin, err := s.client.CreateMultipartUpload(ctx, &s3.CreateMultipartUploadInput{
		Bucket: bucket, Key: object, ContentType: aws.String(contentType),
	})
	if err != nil {
		return err
	}
	defer func() {
		if result == nil {
			return
		}
		abort, cancel := context.WithTimeout(context.WithoutCancel(ctx), 15*time.Second)
		defer cancel()
		_, err := s.client.AbortMultipartUpload(abort, &s3.AbortMultipartUploadInput{Bucket: bucket, Key: object, UploadId: begin.UploadId})
		result = errors.Join(result, err)
	}()
	const maxParts = 10000
	buf := make([]byte, 8<<20)
	parts := make([]types.CompletedPart, 0)
	for number := int32(1); ; number++ {
		n, readErr := io.ReadFull(source, buf)
		if errors.Is(readErr, io.EOF) {
			break
		}
		if readErr != nil && !errors.Is(readErr, io.ErrUnexpectedEOF) {
			return readErr
		}
		if number > maxParts {
			return fmt.Errorf("tenant archive exceeds multipart capacity")
		}
		part, err := s.client.UploadPart(ctx, &s3.UploadPartInput{
			Bucket: bucket, Key: object, UploadId: begin.UploadId, PartNumber: aws.Int32(number),
			Body: bytes.NewReader(buf[:n]), ContentLength: aws.Int64(int64(n)),
		})
		if err != nil {
			return err
		}
		parts = append(parts, types.CompletedPart{ETag: part.ETag, PartNumber: aws.Int32(number)})
		if errors.Is(readErr, io.ErrUnexpectedEOF) {
			break
		}
	}
	if len(parts) == 0 {
		return fmt.Errorf("tenant archive is empty")
	}
	_, err = s.client.CompleteMultipartUpload(ctx, &s3.CompleteMultipartUploadInput{
		Bucket: bucket, Key: object, UploadId: begin.UploadId,
		MultipartUpload: &types.CompletedMultipartUpload{Parts: parts},
	})
	return err
}

// DeleteTenantObjects removes and rechecks only the canonical tenant prefix.
func (s *S3) DeleteTenantObjects(ctx context.Context, tenant domain.TenantID) error {
	if tenant.IsZero() {
		return fmt.Errorf("a tenant ID is required")
	}
	prefix := "t/" + tenant.String() + "/"
	// R2 has no object-version history. For other S3 backends, refuse to
	// finalize against a bucket that could retain earlier versions.
	if s.checksum {
		versioning, err := s.client.GetBucketVersioning(ctx, &s3.GetBucketVersioningInput{Bucket: aws.String(s.bucket)})
		if err != nil {
			return err
		}
		if versioning.Status != "" {
			return fmt.Errorf("final offboarding requires an unversioned bucket")
		}
	}
	if err := s.abortTenantUploads(ctx, prefix); err != nil {
		return err
	}
	// Always list the first page after a deletion. This also verifies the
	// prefix is empty without relying on continuation tokens across deletes.
	for {
		page, err := s.client.ListObjectsV2(ctx, &s3.ListObjectsV2Input{
			Bucket: aws.String(s.bucket), Prefix: aws.String(prefix), MaxKeys: aws.Int32(1000),
		})
		if err != nil {
			return err
		}
		if len(page.Contents) == 0 {
			if aws.ToBool(page.IsTruncated) {
				return fmt.Errorf("storage returned an incomplete empty listing")
			}
			return nil
		}
		keys := make([]types.ObjectIdentifier, 0, len(page.Contents))
		for _, item := range page.Contents {
			if !strings.HasPrefix(aws.ToString(item.Key), prefix) {
				return fmt.Errorf("storage listed an object outside the tenant prefix")
			}
			keys = append(keys, types.ObjectIdentifier{Key: item.Key})
		}
		deleted, err := s.client.DeleteObjects(ctx, &s3.DeleteObjectsInput{
			Bucket: aws.String(s.bucket), Delete: &types.Delete{Objects: keys},
		})
		if err != nil {
			return err
		}
		if len(deleted.Errors) != 0 {
			return fmt.Errorf("storage failed to remove %d tenant objects", len(deleted.Errors))
		}
	}
}

func (s *S3) abortTenantUploads(ctx context.Context, prefix string) error {
	for {
		page, err := s.client.ListMultipartUploads(ctx, &s3.ListMultipartUploadsInput{Bucket: aws.String(s.bucket), Prefix: aws.String(prefix)})
		if err != nil {
			return err
		}
		if len(page.Uploads) == 0 {
			if aws.ToBool(page.IsTruncated) {
				return fmt.Errorf("storage returned an incomplete multipart listing")
			}
			return nil
		}
		for _, item := range page.Uploads {
			if !strings.HasPrefix(aws.ToString(item.Key), prefix) || item.UploadId == nil {
				return fmt.Errorf("storage listed an invalid tenant multipart upload")
			}
			_, err := s.client.AbortMultipartUpload(ctx, &s3.AbortMultipartUploadInput{Bucket: aws.String(s.bucket), Key: item.Key, UploadId: item.UploadId})
			if err != nil && !errors.Is(objectError(err), ErrNotFound) {
				return err
			}
		}
	}
}
