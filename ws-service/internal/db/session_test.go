package db

import (
	"context"
	"database/sql"
	"errors"
	"testing"
	"time"
)

func TestLivingHubIDAcceptsLivingDisposable(t *testing.T) {
	id, err := livingHubID("disposable", "prin_1", sql.NullString{String: "2026-12-31T00:00:00.000Z", Valid: true}, "2026-12-24T00:00:00.000Z")
	if err != nil {
		t.Fatal(err)
	}
	if id != "prin_1" {
		t.Fatalf("id = %q", id)
	}
}

func TestLivingHubIDAcceptsLegacyStreetKind(t *testing.T) {
	id, err := livingHubID("street", "prin_street", sql.NullString{String: "2026-12-31T00:00:00.000Z", Valid: true}, "2026-12-24T00:00:00.000Z")
	if err != nil {
		t.Fatal(err)
	}
	if id != "prin_street" {
		t.Fatalf("id = %q", id)
	}
}

func TestLivingHubIDRejectsExpiredDisposable(t *testing.T) {
	_, err := livingHubID("disposable", "prin_1", sql.NullString{String: "2026-12-23T00:00:00.000Z", Valid: true}, "2026-12-24T00:00:00.000Z")
	if !errors.Is(err, ErrInvalidSession) {
		t.Fatalf("err = %v, want ErrInvalidSession", err)
	}
}

func TestLivingHubIDRejectsDisposableAtExactExpiry(t *testing.T) {
	now := "2026-12-24T00:00:00.000Z"
	_, err := livingHubID("disposable", "prin_1", sql.NullString{String: now, Valid: true}, now)
	if !errors.Is(err, ErrInvalidSession) {
		t.Fatalf("err = %v, want ErrInvalidSession", err)
	}
}

func TestLivingHubIDKeepsLinkedPastExpiresAt(t *testing.T) {
	id, err := livingHubID("linked", "prin_linked", sql.NullString{String: "2020-01-01T00:00:00.000Z", Valid: true}, "2026-12-24T00:00:00.000Z")
	if err != nil {
		t.Fatal(err)
	}
	if id != "prin_linked" {
		t.Fatalf("id = %q", id)
	}
}

func TestLivingHubIDKeepsLegacyClerkKind(t *testing.T) {
	id, err := livingHubID("clerk", "prin_clerk", sql.NullString{}, "2026-12-24T00:00:00.000Z")
	if err != nil {
		t.Fatal(err)
	}
	if id != "prin_clerk" {
		t.Fatalf("id = %q", id)
	}
}

func TestLivingHubIDAcceptsDisposableWithoutExpiry(t *testing.T) {
	id, err := livingHubID("disposable", "prin_open", sql.NullString{}, "2026-12-24T00:00:00.000Z")
	if err != nil {
		t.Fatal(err)
	}
	if id != "prin_open" {
		t.Fatalf("id = %q", id)
	}
}

func TestLivingHubIDRejectsEmptyPrincipal(t *testing.T) {
	_, err := livingHubID("disposable", "", sql.NullString{}, "2026-12-24T00:00:00.000Z")
	if !errors.Is(err, ErrInvalidSession) {
		t.Fatalf("err = %v, want ErrInvalidSession", err)
	}
}

func TestStoreLookupRejectsNonGuestToken(t *testing.T) {
	store := NewStore(nil)
	_, err := store.Lookup(t.Context(), "not-a-guest")
	if !errors.Is(err, ErrInvalidSession) {
		t.Fatalf("err = %v, want ErrInvalidSession", err)
	}
}

func TestStoreLookupNilStore(t *testing.T) {
	var store *Store
	_, err := store.Lookup(t.Context(), "mnj_anon_abc")
	if !errors.Is(err, ErrInvalidSession) {
		t.Fatalf("err = %v, want ErrInvalidSession", err)
	}
}

func livingDisposableRow() cachedSession {
	return cachedSession{
		principalID:      "prin_1",
		username:         "alice",
		kind:             "disposable",
		principalExpires: sql.NullString{String: "2026-12-31T00:00:00.000Z", Valid: true},
		sessionExpires:   "2026-12-31T00:00:00.000Z",
	}
}

func TestStoreLookupAlwaysQueriesTurso(t *testing.T) {
	calls := 0
	store := NewStore(nil)
	store.nowFn = func() time.Time {
		return time.Date(2026, 12, 24, 0, 0, 0, 0, time.UTC)
	}
	store.query = func(context.Context, string, string) (cachedSession, error) {
		calls++
		return livingDisposableRow(), nil
	}

	if _, err := store.Lookup(t.Context(), "mnj_anon_abc"); err != nil {
		t.Fatal(err)
	}
	if _, err := store.Lookup(t.Context(), "mnj_anon_abc"); err != nil {
		t.Fatal(err)
	}
	if calls != 2 {
		t.Fatalf("turso lookups = %d, want 2", calls)
	}
}

func TestStoreLookupCachesDisposableSessionForKeepaliveAndUsername(t *testing.T) {
	calls := 0
	store := NewStore(nil)
	store.nowFn = func() time.Time {
		return time.Date(2026, 12, 24, 0, 0, 0, 0, time.UTC)
	}
	store.query = func(context.Context, string, string) (cachedSession, error) {
		calls++
		return livingDisposableRow(), nil
	}

	id, err := store.Lookup(t.Context(), "mnj_anon_abc")
	if err != nil {
		t.Fatal(err)
	}
	if id != "prin_1" {
		t.Fatalf("id = %q", id)
	}
	name, err := store.LookupChatUsername(t.Context(), "mnj_anon_abc", "")
	if err != nil {
		t.Fatal(err)
	}
	if name != "alice" {
		t.Fatalf("username = %q", name)
	}
	cached, err := store.LookupCached(t.Context(), "mnj_anon_abc")
	if err != nil {
		t.Fatal(err)
	}
	if cached != "prin_1" {
		t.Fatalf("cached id = %q", cached)
	}
	if calls != 1 {
		t.Fatalf("turso lookups = %d, want 1", calls)
	}
}

func TestStoreLookupCachedRefetchesAfterCacheTTL(t *testing.T) {
	calls := 0
	now := time.Date(2026, 12, 24, 0, 0, 0, 0, time.UTC)
	store := NewStore(nil)
	store.nowFn = func() time.Time { return now }
	store.query = func(context.Context, string, string) (cachedSession, error) {
		calls++
		return livingDisposableRow(), nil
	}

	if _, err := store.Lookup(t.Context(), "mnj_anon_abc"); err != nil {
		t.Fatal(err)
	}
	now = now.Add(sessionCacheTTL)
	if _, err := store.LookupCached(t.Context(), "mnj_anon_abc"); err != nil {
		t.Fatal(err)
	}
	if calls != 2 {
		t.Fatalf("turso lookups = %d, want 2", calls)
	}
}

func TestStoreLookupCachedRefetchesWhenCachedExpiryLapses(t *testing.T) {
	calls := 0
	now := time.Date(2026, 12, 24, 0, 0, 0, 0, time.UTC)
	store := NewStore(nil)
	store.nowFn = func() time.Time { return now }
	store.query = func(context.Context, string, string) (cachedSession, error) {
		calls++
		row := livingDisposableRow()
		if calls == 1 {
			row.principalExpires = sql.NullString{String: "2026-12-24T00:00:30.000Z", Valid: true}
		}
		return row, nil
	}

	if _, err := store.Lookup(t.Context(), "mnj_anon_abc"); err != nil {
		t.Fatal(err)
	}
	now = now.Add(40 * time.Second)
	id, err := store.LookupCached(t.Context(), "mnj_anon_abc")
	if err != nil {
		t.Fatal(err)
	}
	if id != "prin_1" {
		t.Fatalf("id = %q", id)
	}
	if calls != 2 {
		t.Fatalf("turso lookups = %d, want 2", calls)
	}
}

func TestStoreLookupDoesNotCacheFailures(t *testing.T) {
	calls := 0
	store := NewStore(nil)
	store.query = func(context.Context, string, string) (cachedSession, error) {
		calls++
		return cachedSession{}, ErrInvalidSession
	}

	if _, err := store.Lookup(t.Context(), "mnj_anon_abc"); !errors.Is(err, ErrInvalidSession) {
		t.Fatalf("err = %v", err)
	}
	if _, err := store.Lookup(t.Context(), "mnj_anon_abc"); !errors.Is(err, ErrInvalidSession) {
		t.Fatalf("err = %v", err)
	}
	if calls != 2 {
		t.Fatalf("turso lookups = %d, want 2", calls)
	}
	if got := store.cache.len(); got != 0 {
		t.Fatalf("failed lookups left %d cached entries", got)
	}
}

func TestStoreInvalidateTokenDropsCache(t *testing.T) {
	calls := 0
	store := NewStore(nil)
	store.nowFn = func() time.Time {
		return time.Date(2026, 12, 24, 0, 0, 0, 0, time.UTC)
	}
	store.query = func(context.Context, string, string) (cachedSession, error) {
		calls++
		return livingDisposableRow(), nil
	}

	if _, err := store.Lookup(t.Context(), "mnj_anon_abc"); err != nil {
		t.Fatal(err)
	}
	store.InvalidateToken("mnj_anon_abc")
	if _, err := store.LookupCached(t.Context(), "mnj_anon_abc"); err != nil {
		t.Fatal(err)
	}
	if calls != 2 {
		t.Fatalf("turso lookups = %d, want 2", calls)
	}
}

func TestStoreLookupCachedDoesNotRestoreAfterInvalidate(t *testing.T) {
	calls := 0
	store := NewStore(nil)
	store.nowFn = func() time.Time {
		return time.Date(2026, 12, 24, 0, 0, 0, 0, time.UTC)
	}
	store.query = func(context.Context, string, string) (cachedSession, error) {
		calls++
		if calls == 1 {
			store.InvalidateToken("mnj_anon_abc")
		}
		return livingDisposableRow(), nil
	}

	if _, err := store.LookupCached(t.Context(), "mnj_anon_abc"); err != nil {
		t.Fatal(err)
	}
	if _, err := store.LookupCached(t.Context(), "mnj_anon_abc"); err != nil {
		t.Fatal(err)
	}
	if calls != 2 {
		t.Fatalf("turso lookups = %d, want 2", calls)
	}
}

func TestSessionCacheCapsEntries(t *testing.T) {
	now := time.Date(2026, 12, 24, 0, 0, 0, 0, time.UTC)
	cache := newSessionCache()
	cache.max = 2
	row := livingDisposableRow()
	_, ticketA, _ := cache.get("a", now, sessionCacheTTL)
	cache.set("a", row, ticketA, now, sessionCacheTTL)
	_, ticketB, _ := cache.get("b", now.Add(time.Second), sessionCacheTTL)
	cache.set("b", row, ticketB, now.Add(time.Second), sessionCacheTTL)
	_, ticketC, _ := cache.get("c", now.Add(2*time.Second), sessionCacheTTL)
	cache.set("c", row, ticketC, now.Add(2*time.Second), sessionCacheTTL)
	if cache.len() != 2 {
		t.Fatalf("len = %d, want 2", cache.len())
	}
	if _, _, ok := cache.get("a", now.Add(3*time.Second), sessionCacheTTL); ok {
		t.Fatal("oldest entry should have been evicted")
	}
}

func TestSessionCacheStaleTicketCannotRestoreAfterTombstoneSweep(t *testing.T) {
	now := time.Date(2026, 12, 24, 0, 0, 0, 0, time.UTC)
	cache := newSessionCache()
	_, stale, _ := cache.get("token", now, sessionCacheTTL)
	cache.invalidate("token", now)
	cache.sweepLocked(now.Add(sessionCacheTTL), sessionCacheTTL)

	cache.set("token", livingDisposableRow(), stale, now, sessionCacheTTL)
	if got := cache.len(); got != 0 {
		t.Fatalf("stale lookup restored an invalidated entry; len = %d", got)
	}
}

func TestSessionCacheStaleTicketCannotRestoreAfterEviction(t *testing.T) {
	now := time.Date(2026, 12, 24, 0, 0, 0, 0, time.UTC)
	cache := newSessionCache()
	cache.max = 1
	_, stale, _ := cache.get("token", now, sessionCacheTTL)
	cache.invalidate("token", now)
	_, _, _ = cache.get("other", now.Add(time.Second), sessionCacheTTL)

	cache.set("token", livingDisposableRow(), stale, now, sessionCacheTTL)
	if got := cache.len(); got != 0 {
		t.Fatalf("stale lookup restored an evicted invalidation; len = %d", got)
	}
}

func TestStoreInvalidateTokenNilStore(t *testing.T) {
	var store *Store
	store.InvalidateToken("mnj_anon_abc")
}

func TestIsoNowMatchesJSMillis(t *testing.T) {
	got := isoNow()
	if len(got) != len("2026-12-24T21:00:00.000Z") {
		t.Fatalf("isoNow = %q, unexpected length", got)
	}
	if got[len(got)-1] != 'Z' {
		t.Fatalf("isoNow = %q, want UTC Z", got)
	}
}
