package auth

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"strings"
)

// GuestTokenPrefix is the Worker-issued disposable session token prefix.
const GuestTokenPrefix = "mnj_anon_"

// GuestLookup resolves a Worker-issued disposable session token to a hub user ID.
// Lookup always hits Turso so a revoked session cannot open a new socket from cache.
type GuestLookup interface {
	Lookup(ctx context.Context, token string) (userID string, err error)
}

// CachedGuestLookup is the keepalive path. A short in-process cache is OK there
// because connect already verified the token against Turso.
type CachedGuestLookup interface {
	LookupCached(ctx context.Context, token string) (userID string, err error)
}

// ChatUsernameLookup optionally resolves a safe display username without
// changing the internal user ID used for diary event routing.
type ChatUsernameLookup interface {
	LookupChatUsername(ctx context.Context, token, userID string) (string, error)
}

// TokenCache drops a cached disposable session after the socket is closed as
// unauthorized so the next lookup hits Turso.
type TokenCache interface {
	InvalidateToken(token string)
}

// IsGuestToken reports whether token is a Worker-issued disposable session.
func IsGuestToken(token string) bool {
	return strings.HasPrefix(strings.TrimSpace(token), GuestTokenPrefix)
}

// HashToken returns the SHA-256 hex digest used as sessions.token_hash.
func HashToken(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:])
}
