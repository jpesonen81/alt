package db

import (
	"context"
	"database/sql"
	"errors"
	"time"

	"github.com/jpesonen81/alt/ws-service/internal/auth"
)

// ErrInvalidSession is returned when a disposable token is missing, revoked,
// expired, or belongs to an expired disposable principal. The gateway does not
// burn owners; that stays on the Worker.
var ErrInvalidSession = errors.New("invalid session")

const lookupTimeout = 5 * time.Second

const activeSessionQuery = `
SELECT s.principal_id, p.kind, p.expires_at
FROM sessions s
INNER JOIN principals p ON p.id = s.principal_id
WHERE s.token_hash = ? AND s.revoked_at IS NULL AND s.expires_at > ?
LIMIT 1
`

const chatSessionQuery = `
SELECT p.username, p.kind, p.expires_at
FROM sessions s
INNER JOIN principals p ON p.id = s.principal_id
WHERE s.token_hash = ? AND s.revoked_at IS NULL AND s.expires_at > ?
LIMIT 1
`

const clerkChatUsernameQuery = `
SELECT p.username
FROM principals p
INNER JOIN identities i ON i.principal_id = p.id
WHERE i.provider = 'clerk' AND i.subject = ?
LIMIT 1
`

// Store looks up Worker-issued disposable sessions in Turso.
type Store struct {
	db *sql.DB
}

// NewStore keeps the process-wide Turso connection for session lookups.
func NewStore(database *sql.DB) *Store {
	return &Store{db: database}
}

// Lookup hashes a mnj_anon_ token and returns the living principal ID.
func (s *Store) Lookup(ctx context.Context, token string) (string, error) {
	if s == nil || s.db == nil || !auth.IsGuestToken(token) {
		return "", ErrInvalidSession
	}

	lookupCtx, cancel := context.WithTimeout(ctx, lookupTimeout)
	defer cancel()

	now := isoNow()
	var principalID, kind string
	var principalExpires sql.NullString
	err := s.db.QueryRowContext(lookupCtx, activeSessionQuery, auth.HashToken(token), now).Scan(
		&principalID,
		&kind,
		&principalExpires,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return "", ErrInvalidSession
	}
	if err != nil {
		return "", err
	}
	return livingHubID(kind, principalID, principalExpires, now)
}

// LookupChatUsername resolves only a display name. The internal user ID remains
// separate and is never needed by browser chat messages.
func (s *Store) LookupChatUsername(ctx context.Context, token, userID string) (string, error) {
	if s == nil || s.db == nil {
		return "", ErrInvalidSession
	}
	lookupCtx, cancel := context.WithTimeout(ctx, lookupTimeout)
	defer cancel()
	now := isoNow()

	if auth.IsGuestToken(token) {
		var username, kind sql.NullString
		var principalExpires sql.NullString
		err := s.db.QueryRowContext(lookupCtx, chatSessionQuery, auth.HashToken(token), now).Scan(
			&username,
			&kind,
			&principalExpires,
		)
		if errors.Is(err, sql.ErrNoRows) {
			return "", ErrInvalidSession
		}
		if err != nil {
			return "", err
		}
		if expiredDisposable(kind.String, principalExpires, now) {
			return "", ErrInvalidSession
		}
		return username.String, nil
	}

	if userID == "" {
		return "", nil
	}
	var username sql.NullString
	err := s.db.QueryRowContext(lookupCtx, clerkChatUsernameQuery, userID).Scan(&username)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	return username.String, nil
}

func livingHubID(kind, principalID string, principalExpires sql.NullString, now string) (string, error) {
	if expiredDisposable(kind, principalExpires, now) {
		return "", ErrInvalidSession
	}
	if principalID == "" {
		return "", ErrInvalidSession
	}
	return principalID, nil
}

func expiredDisposable(kind string, expiresAt sql.NullString, now string) bool {
	if kind == "linked" || kind == "clerk" {
		return false
	}
	if !expiresAt.Valid || expiresAt.String == "" {
		return false
	}
	return expiresAt.String <= now
}

func isoNow() string {
	return time.Now().UTC().Format("2006-01-02T15:04:05.000") + "Z"
}
