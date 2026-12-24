package auth

import (
	"context"
	"fmt"
	"strings"

	"github.com/clerk/clerk-sdk-go/v2"
	"github.com/clerk/clerk-sdk-go/v2/jwks"
	"github.com/clerk/clerk-sdk-go/v2/jwt"
)

// Verifier validates Clerk session JWTs and returns the Clerk user ID.
type Verifier struct {
	jwksClient *jwks.Client
}

// NewVerifier configures the Clerk SDK with the backend secret key.
func NewVerifier(secretKey string) *Verifier {
	clerk.SetKey(secretKey)
	cfg := &clerk.ClientConfig{}
	cfg.Key = clerk.String(secretKey)
	return &Verifier{jwksClient: jwks.NewClient(cfg)}
}

// Verify checks a Clerk JWT and returns claims.Subject (the user ID).
func (v *Verifier) Verify(ctx context.Context, token string) (string, error) {
	token = strings.TrimSpace(token)
	if token == "" {
		return "", fmt.Errorf("missing token")
	}

	claims, err := jwt.Verify(ctx, &jwt.VerifyParams{
		Token:      token,
		JWKSClient: v.jwksClient,
	})
	if err != nil {
		return "", err
	}
	if claims.Subject == "" {
		return "", fmt.Errorf("token missing subject")
	}
	return claims.Subject, nil
}
