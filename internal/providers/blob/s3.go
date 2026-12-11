package blob

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	v4 "github.com/aws/aws-sdk-go-v2/aws/signer/v4"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	smithyhttp "github.com/aws/smithy-go/transport/http"
)

var ErrNotFound = errors.New("object not found")

type PutSpec struct {
	ContentType string
	Bytes       int64
	SHA256      []byte
}

type SignedPut struct {
	URL     string
	Headers map[string]string
}

type Object struct {
	ContentType string
	Bytes       int64
}

type Store interface {
	PresignPut(context.Context, string, PutSpec, time.Duration) (SignedPut, error)
	PresignGet(context.Context, string, time.Duration) (string, error)
	Head(context.Context, string) (Object, error)
	Get(context.Context, string) (io.ReadCloser, error)
	Put(context.Context, string, string, []byte) error
	Delete(context.Context, string) error
}

type S3Config struct {
	Endpoint, Region, Bucket, AccessKey, SecretKey string
	HTTPClient                                     *http.Client
}

type S3 struct {
	client   *s3.Client
	presign  *s3.PresignClient
	bucket   string
	checksum bool
}

// NewS3 configures a private S3-compatible bucket. It makes no network requests.
func NewS3(config S3Config) (*S3, error) {
	endpoint, err := url.Parse(config.Endpoint)
	if err != nil || endpoint.Host == "" || endpoint.User != nil || endpoint.RawQuery != "" ||
		endpoint.Fragment != "" || (endpoint.Scheme != "https" && endpoint.Scheme != "http") ||
		config.Bucket == "" || config.AccessKey == "" || config.SecretKey == "" {
		return nil, errors.New("invalid S3 bucket connection settings")
	}
	region := config.Region
	if region == "" {
		region = "auto"
	}
	client := config.HTTPClient
	if client == nil {
		client = &http.Client{Timeout: 120 * time.Second}
	}
	options := s3.Options{
		BaseEndpoint: aws.String(endpoint.String()),
		Region:       region, HTTPClient: client, UsePathStyle: true,
		Credentials: aws.CredentialsProviderFunc(func(context.Context) (aws.Credentials, error) {
			return aws.Credentials{AccessKeyID: config.AccessKey, SecretAccessKey: config.SecretKey, Source: "application config"}, nil
		}),
		RequestChecksumCalculation: aws.RequestChecksumCalculationWhenRequired,
	}
	sdk := s3.New(options)
	presign := s3.NewPresignClient(sdk, func(options *s3.PresignOptions) {
		options.Presigner = v4.NewSigner(func(options *v4.SignerOptions) {
			options.DisableHeaderHoisting = true
			options.DisableURIPathEscaping = true
		})
	})
	host := strings.ToLower(endpoint.Hostname())
	return &S3{client: sdk, presign: presign, bucket: config.Bucket, checksum: !strings.HasSuffix(host, ".r2.cloudflarestorage.com")}, nil
}

func (s *S3) PresignPut(ctx context.Context, key string, spec PutSpec, ttl time.Duration) (SignedPut, error) {
	input := &s3.PutObjectInput{
		Bucket: aws.String(s.bucket), Key: aws.String(key),
		ContentType: aws.String(spec.ContentType), ContentLength: aws.Int64(spec.Bytes),
		IfNoneMatch: aws.String("*"),
	}
	if len(spec.SHA256) != 0 {
		value := base64.StdEncoding.EncodeToString(spec.SHA256)
		if s.checksum {
			input.ChecksumSHA256 = aws.String(value)
		} else {
			// R2's single PUT does not support the full-object SHA-256 checksum.
			// Bind the claimed digest in signed metadata; registration checks the bytes.
			input.Metadata = map[string]string{"sha256": value}
		}
	}
	request, err := s.presign.PresignPutObject(ctx, input, s3.WithPresignExpires(ttl))
	if err != nil {
		return SignedPut{}, fmt.Errorf("sign object upload: %w", err)
	}
	headers := make(map[string]string)
	for name, values := range request.SignedHeader {
		if !strings.EqualFold(name, "host") && !strings.EqualFold(name, "content-length") {
			headers[http.CanonicalHeaderKey(name)] = strings.Join(values, ",")
		}
	}
	return SignedPut{URL: request.URL, Headers: headers}, nil
}

func (s *S3) PresignGet(ctx context.Context, key string, ttl time.Duration) (string, error) {
	request, err := s.presign.PresignGetObject(ctx, &s3.GetObjectInput{Bucket: aws.String(s.bucket), Key: aws.String(key)}, s3.WithPresignExpires(ttl))
	if err != nil {
		return "", fmt.Errorf("sign object download: %w", err)
	}
	return request.URL, nil
}

func (s *S3) Head(ctx context.Context, key string) (Object, error) {
	out, err := s.client.HeadObject(ctx, &s3.HeadObjectInput{Bucket: aws.String(s.bucket), Key: aws.String(key)})
	if err != nil {
		return Object{}, objectError(err)
	}
	return Object{ContentType: aws.ToString(out.ContentType), Bytes: aws.ToInt64(out.ContentLength)}, nil
}

func (s *S3) Get(ctx context.Context, key string) (io.ReadCloser, error) {
	out, err := s.client.GetObject(ctx, &s3.GetObjectInput{
		Bucket: aws.String(s.bucket), Key: aws.String(key),
	}, func(options *s3.Options) {
		options.ResponseChecksumValidation = aws.ResponseChecksumValidationWhenRequired
	})
	if err != nil {
		return nil, objectError(err)
	}
	return out.Body, nil
}

func (s *S3) Put(ctx context.Context, key, contentType string, data []byte) error {
	_, err := s.client.PutObject(ctx, &s3.PutObjectInput{
		Bucket: aws.String(s.bucket), Key: aws.String(key), ContentType: aws.String(contentType),
		ContentLength: aws.Int64(int64(len(data))), Body: bytes.NewReader(data),
	})
	return objectError(err)
}

func (s *S3) Delete(ctx context.Context, key string) error {
	_, err := s.client.DeleteObject(ctx, &s3.DeleteObjectInput{Bucket: aws.String(s.bucket), Key: aws.String(key)})
	err = objectError(err)
	if errors.Is(err, ErrNotFound) {
		return nil
	}
	return err
}

func objectError(err error) error {
	if response, ok := errors.AsType[*smithyhttp.ResponseError](err); ok && response.HTTPStatusCode() == http.StatusNotFound {
		return ErrNotFound
	}
	return err
}
