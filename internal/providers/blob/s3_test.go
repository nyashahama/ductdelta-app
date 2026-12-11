package blob

import (
	"crypto/sha256"
	"encoding/base64"
	"net/url"
	"strings"
	"testing"
	"time"
)

func TestPresignUpload(t *testing.T) {
	digest := sha256.Sum256([]byte("synthetic PDF"))
	for _, tc := range []struct{ endpoint, checksumHeader string }{
		{"https://local-storage.test", "X-Amz-Checksum-Sha256"},
		{"https://example.r2.cloudflarestorage.com", "X-Amz-Meta-Sha256"},
	} {
		t.Run(tc.endpoint, func(t *testing.T) {
			objects, err := NewS3(S3Config{Endpoint: tc.endpoint, Bucket: "synthetic", Region: "auto", AccessKey: "synthetic", SecretKey: "synthetic"})
			if err != nil {
				t.Fatal(err)
			}
			signed, err := objects.PresignPut(t.Context(), "t/tenant/uploads/test", PutSpec{ContentType: "application/pdf", Bytes: 13, SHA256: digest[:]}, 15*time.Minute)
			if err != nil {
				t.Fatal(err)
			}
			u, err := url.Parse(signed.URL)
			if err != nil {
				t.Fatal(err)
			}
			if u.Path != "/synthetic/t/tenant/uploads/test" || u.Query().Get("X-Amz-Expires") != "900" {
				t.Fatalf("unexpected path or expiry %s", u)
			}
			fields := strings.Split(u.Query().Get("X-Amz-SignedHeaders"), ";")
			expected := map[string]string{"Content-Type": "application/pdf", "If-None-Match": "*", tc.checksumHeader: base64.StdEncoding.EncodeToString(digest[:])}
			for name, value := range expected {
				if signed.Headers[name] != value || !contains(fields, strings.ToLower(name)) {
					t.Fatalf("%s was not a required signed header: headers=%v, signed=%v", name, signed.Headers, fields)
				}
			}
		})
	}
}

func contains(values []string, want string) bool {
	for _, value := range values {
		if value == want {
			return true
		}
	}
	return false
}
