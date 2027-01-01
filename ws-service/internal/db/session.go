package db

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"time"

	"github.com/jpesonen81/alt/ws-service/internal/auth"
)

// ErrInvalidSession is returned when a disposable token is missing, revoked,
// expired, or belongs to an expired disposable principal. The gateway does not
// burn owners; that stays on the Worker.
var ErrInvalidSession = errors.New("invalid session")

const (
	lookupTimeout   = 5 * time.Second
	sessionCacheTTL = 45 * time.Second
)

const disposableSessionQuery = `
SELECT s.principal_id, p.username, p.kind, p.expires_at, s.expires_at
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

type cachedSession struct {
	principalID      string
	username         string
	kind             string
	principalExpires sql.NullString
	sessionExpires   string
	cachedAt         time.Time
}

// Store looks up Worker-issued disposable sessions in Turso.
type Store struct {
	db    *sql.DB
	cache *sessionCache
	nowFn func() time.Time
	query func(ctx context.Context, hash, now string) (cachedSession, error)
}

// NewStore keeps the process-wide Turso connection for session lookups.
func NewStore(database *sql.DB) *Store {
	return &Store{db: database, cache: newSessionCache()}
}

// Lookup hashes a mnj_anon_ token and returns the living principal ID.
// The connect path always queries Turso so a revoked session cannot reuse cache.
func (s *Store) Lookup(ctx context.Context, token string) (string, error) {
	rec, err := s.lookupDisposable(ctx, token, false)
	if err != nil {
		return "", err
	}
	return rec.principalID, nil
}

// LookupCached is the keepalive path: a living cached row is reused until TTL,
// then Turso is queried. A cached expiry miss falls through to Turso so a
// renewed disposable account is not dropped from a stale principalExpires.
func (s *Store) LookupCached(ctx context.Context, token string) (string, error) {
	rec, err := s.lookupDisposable(ctx, token, true)
	if err != nil {
		return "", err
	}
	return rec.principalID, nil
}

// LookupChatUsername resolves only a display name. The internal user ID remains
// separate and is never needed by browser chat messages. Disposable lookups
// reuse the cached Turso row filled by Lookup on connect.
func (s *Store) LookupChatUsername(ctx context.Context, token, userID string) (string, error) {
	if s == nil {
		return "", ErrInvalidSession
	}
	if auth.IsGuestToken(token) {
		rec, err := s.lookupDisposable(ctx, token, true)
		if err != nil {
			return "", err
		}
		return rec.username, nil
	}
	if s.db == nil {
		return "", ErrInvalidSession
	}
	if userID == "" {
		return "", nil
	}

	lookupCtx, cancel := context.WithTimeout(ctx, lookupTimeout)
	defer cancel()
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

// InvalidateToken drops a cached disposable session so the next lookup hits Turso.
func (s *Store) InvalidateToken(token string) {
	if s == nil || s.cache == nil {
		return
	}
	s.cache.invalidate(auth.HashToken(strings.TrimSpace(token)), s.clock())
}

func (s *Store) lookupDisposable(ctx context.Context, token string, useCache bool) (cachedSession, error) {
	if s == nil || !auth.IsGuestToken(token) {
		return cachedSession{}, ErrInvalidSession
	}

	token = strings.TrimSpace(token)
	hash := auth.HashToken(token)
	nowTime := s.clock()
	now := formatISO(nowTime)

	rec, gen, ok := s.cache.get(hash, nowTime, sessionCacheTTL)
	if useCache && ok {
		if err := rec.living(now); err == nil {
			return rec, nil
		}
		s.cache.invalidate(hash, nowTime)
		gen = s.cache.generation(hash)
	}

	if s.query == nil && s.db == nil {
		s.cache.abandon(hash, gen)
		return cachedSession{}, ErrInvalidSession
	}

	lookupCtx, cancel := context.WithTimeout(ctx, lookupTimeout)
	defer cancel()
	rec, err := s.queryDisposable(lookupCtx, hash, now)
	if err != nil {
		s.cache.abandon(hash, gen)
		return cachedSession{}, err
	}
	if err := rec.living(now); err != nil {
		s.cache.abandon(hash, gen)
		return cachedSession{}, err
	}
	s.cache.set(hash, rec, gen, nowTime, sessionCacheTTL)
	return rec, nil
}

func (s *Store) queryDisposable(ctx context.Context, hash, now string) (cachedSession, error) {
	if s.query != nil {
		return s.query(ctx, hash, now)
	}

	var rec cachedSession
	var username sql.NullString
	err := s.db.QueryRowContext(ctx, disposableSessionQuery, hash, now).Scan(
		&rec.principalID,
		&username,
		&rec.kind,
		&rec.principalExpires,
		&rec.sessionExpires,
	)
	if errors.Is(err, sql.ErrNoRows) {
		return cachedSession{}, ErrInvalidSession
	}
	if err != nil {
		return cachedSession{}, err
	}
	rec.username = username.String
	return rec, nil
}

func (s *Store) clock() time.Time {
	if s != nil && s.nowFn != nil {
		return s.nowFn()
	}
	return time.Now().UTC()
}

func (rec cachedSession) living(now string) error {
	if rec.sessionExpires != "" && rec.sessionExpires <= now {
		return ErrInvalidSession
	}
	_, err := livingHubID(rec.kind, rec.principalID, rec.principalExpires, now)
	return err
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

func formatISO(t time.Time) string {
	return t.UTC().Format("2006-01-02T15:04:05.000") + "Z"
}

func isoNow() string {
	return formatISO(time.Now())
}
