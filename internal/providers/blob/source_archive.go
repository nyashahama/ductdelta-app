package blob

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net"
	"net/url"
	"os"
	"regexp"
	"strings"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/google/uuid"
	"github.com/nyashahama/ductdelta-app/internal/domain"
)

var originalName = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$`)
var archiveGeneration = regexp.MustCompile(`^\d{8}T\d{6}Z-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)

// OriginalArchiver reads primary objects and creates and verifies offsite copies.
type OriginalArchiver struct {
	primary, backup *S3
	destination     string
	verifyLegacy    func(string, io.Reader) error
}

func NewOriginalArchiver(primary, backup S3Config, verifyLegacy func(string, io.Reader) error) (*OriginalArchiver, error) {
	a, err := archiveEndpoint(primary.Endpoint)
	if err != nil {
		return nil, err
	}
	b, err := archiveEndpoint(backup.Endpoint)
	if err != nil {
		return nil, err
	}
	if storageAccount(a) == storageAccount(b) || primary.AccessKey == backup.AccessKey || primary.SecretKey == backup.SecretKey {
		return nil, errors.New("primary and archive require distinct account endpoints and credentials")
	}
	source, err := NewS3(primary)
	if err != nil {
		return nil, err
	}
	destination, err := NewS3(backup)
	if err != nil {
		return nil, err
	}
	return &OriginalArchiver{primary: source, backup: destination, verifyLegacy: verifyLegacy,
		destination: strings.TrimRight(b.String(), "/") + "/" + backup.Bucket}, nil
}

func archiveEndpoint(raw string) (*url.URL, error) {
	u, err := url.Parse(raw)
	if err != nil || u.Hostname() == "" || (u.Path != "" && u.Path != "/") {
		return nil, errors.New("archive endpoints require an account URL without a path")
	}
	if u.Scheme != "https" && !(u.Scheme == "http" && net.ParseIP(u.Hostname()).IsLoopback()) {
		return nil, errors.New("archive endpoints require HTTPS or a loopback test endpoint")
	}
	return u, nil
}

func storageAccount(u *url.URL) string {
	host := strings.TrimSuffix(strings.ToLower(u.Hostname()), ".")
	if strings.HasSuffix(host, ".r2.cloudflarestorage.com") {
		account, _, _ := strings.Cut(host, ".")
		return account + ".r2.cloudflarestorage.com"
	}
	if net.ParseIP(host).IsLoopback() {
		return strings.ToLower(u.Host)
	}
	return host
}

// Copy streams the original to private scratch space, verifies it, then writes
// and reads back the immutable copy. A repeated generation reuses an exact match.
func (a *OriginalArchiver) Copy(ctx context.Context, item domain.SourceArchive) (domain.SourceArchiveReceipt, error) {
	receipt := domain.SourceArchiveReceipt{Observed: len(item.SHA256) == 0}
	tenant, err := domain.ParseTenantID(item.Tenant)
	name, scoped := strings.CutPrefix(item.Key, "t/"+item.Tenant+"/uploads/")
	id, idErr := uuid.Parse(item.ID)
	if err != nil || tenant.String() != item.Tenant || !scoped || !originalName.MatchString(name) ||
		idErr != nil || id.String() != item.ID || item.RequestedAt.IsZero() ||
		(item.Kind != "manual" && item.Kind != "photo") ||
		item.Bytes < 1 || item.Bytes > 200<<20 ||
		(len(item.SHA256) != sha256.Size && !receipt.Observed) {
		return receipt, errors.New("invalid original archive request")
	}
	if receipt.Observed && (item.Kind != "photo" || a.verifyLegacy == nil) {
		return receipt, errors.New("original has no recorded SHA-256; use --verify-legacy-photos for an eligible photo")
	}
	source, err := a.primary.Get(ctx, item.Key)
	label := "primary original"
	if errors.Is(err, ErrNotFound) && item.PriorDestination != "" && !receipt.Observed {
		// A previous purge may already have removed this primary object. A
		// same-account, same-source copy can supply bytes for a new generation.
		prefix := "originals/" + item.Key + "/" + hex.EncodeToString(item.SHA256) + "/"
		generation, ok := strings.CutPrefix(item.PriorDestination, a.destination+"/"+prefix)
		if !ok || !archiveGeneration.MatchString(generation) {
			return receipt, errors.New("prior receipt is outside the configured archive account or original prefix")
		}
		source, err = a.backup.Get(ctx, prefix+generation)
		label = "prior archive original"
	}
	if err != nil {
		return receipt, fmt.Errorf("read %s: %w", label, err)
	}
	defer func() { _ = source.Close() }()
	file, err := os.CreateTemp("", "ductdelta-original-")
	if err != nil {
		return receipt, err
	}
	defer func() { _ = file.Close() }()
	if err := os.Remove(file.Name()); err != nil {
		return receipt, err
	}
	digest, err := digestOriginal(io.TeeReader(source, file), item.Bytes)
	if err != nil {
		return receipt, fmt.Errorf("verify %s: %w", label, err)
	}
	if receipt.Observed {
		// Legacy rows have no historical digest. Validate the recorded image
		// format before establishing the first observed digest of the raw file.
		if err := a.verifyLegacy(item.ContentType, io.NewSectionReader(file, 0, item.Bytes)); err != nil {
			return receipt, fmt.Errorf("verify legacy photo: %w", err)
		}
	} else if !bytes.Equal(digest[:], item.SHA256) {
		return receipt, fmt.Errorf("%s differs from its recorded SHA-256", label)
	}
	hexDigest := hex.EncodeToString(digest[:])
	key := "originals/" + item.Key + "/" + hexDigest + "/" + item.RequestedAt.UTC().Format("20060102T150405Z") + "-" + item.ID
	err = a.verifyCopy(ctx, key, item.Bytes, digest)
	if errors.Is(err, ErrNotFound) {
		_, writeErr := a.backup.client.PutObject(ctx, &s3.PutObjectInput{
			Bucket: aws.String(a.backup.bucket), Key: aws.String(key), IfNoneMatch: aws.String("*"),
			ContentType: aws.String(item.ContentType), ContentLength: aws.Int64(item.Bytes),
			Body:     io.NewSectionReader(file, 0, item.Bytes),
			Metadata: map[string]string{"sha256": hexDigest},
		}, func(options *s3.Options) { options.Retryer = aws.NopRetryer{} })
		// A concurrent or timed-out PUT can already have created the object.
		// Read back the exact key even when PUT did not report success.
		err = a.verifyCopy(ctx, key, item.Bytes, digest)
		if err != nil && writeErr != nil {
			return receipt, fmt.Errorf("create archive object: %w", errors.Join(writeErr, err))
		}
	}
	if err != nil {
		return receipt, err
	}
	receipt.Destination, receipt.SHA256 = a.destination+"/"+key, digest
	return receipt, nil
}

func (a *OriginalArchiver) verifyCopy(ctx context.Context, key string, size int64, digest [sha256.Size]byte) error {
	body, err := a.backup.Get(ctx, key)
	if err != nil {
		return fmt.Errorf("read back archive object: %w", err)
	}
	defer func() { _ = body.Close() }()
	found, err := digestOriginal(body, size)
	if err != nil {
		return fmt.Errorf("verify archive copy: %w", err)
	}
	if found != digest {
		return errors.New("archive copy differs from the verified original")
	}
	return nil
}

func digestOriginal(reader io.Reader, size int64) ([sha256.Size]byte, error) {
	var digest [sha256.Size]byte
	h := sha256.New()
	n, err := io.Copy(h, io.LimitReader(reader, size+1))
	if err != nil {
		return digest, err
	}
	if n != size {
		return digest, errors.New("original byte count differs from the recorded length")
	}
	return [sha256.Size]byte(h.Sum(nil)), nil
}
