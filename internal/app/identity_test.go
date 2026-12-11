package app

import (
	"context"
	"errors"
	"testing"

	"github.com/nyashahama/ductdelta-app/internal/domain"
)

func TestIdentityRejectsInvalidSignInWithoutStorage(t *testing.T) {
	identity := NewIdentity(nil, nil)
	if err := identity.RequestCode(context.Background(), "nonsense", RequestMeta{}); !errors.Is(err, domain.ErrValidation) {
		t.Fatalf("RequestCode invalid email = %v", err)
	}
	if _, err := identity.VerifyCode(context.Background(), "a@example.test", "123456", "desktop", RequestMeta{}); !errors.Is(err, domain.ErrValidation) {
		t.Fatalf("VerifyCode invalid client = %v", err)
	}
	if _, err := identity.Authenticate(context.Background(), "bad", "bearer"); !errors.Is(err, domain.ErrUnauthenticated) {
		t.Fatalf("Authenticate invalid token = %v", err)
	}
}
