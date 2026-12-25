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

func TestStoreLookupCachesDisposableSession(t *testing.T) {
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
	if _, err := store.Lookup(t.Context(), "mnj_anon_abc"); err != nil {
		t.Fatal(err)
	}
	if calls != 1 {
		t.Fatalf("turso lookups = %d, want 1", calls)
	}
}

func TestStoreLookupRefetchesAfterCacheTTL(t *testing.T) {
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
	if _, err := store.Lookup(t.Context(), "mnj_anon_abc"); err != nil {
		t.Fatal(err)
	}
	if calls != 2 {
		t.Fatalf("turso lookups = %d, want 2", calls)
	}
}

func TestStoreLookupRejectsCachedExpiryWithoutRefetch(t *testing.T) {
	calls := 0
	now := time.Date(2026, 12, 24, 0, 0, 0, 0, time.UTC)
	store := NewStore(nil)
	store.nowFn = func() time.Time { return now }
	store.query = func(context.Context, string, string) (cachedSession, error) {
		calls++
		row := livingDisposableRow()
		row.principalExpires = sql.NullString{String: "2026-12-24T00:00:30.000Z", Valid: true}
		return row, nil
	}

	if _, err := store.Lookup(t.Context(), "mnj_anon_abc"); err != nil {
		t.Fatal(err)
	}
	now = now.Add(40 * time.Second)
	_, err := store.Lookup(t.Context(), "mnj_anon_abc")
	if !errors.Is(err, ErrInvalidSession) {
		t.Fatalf("err = %v, want ErrInvalidSession", err)
	}
	if calls != 1 {
		t.Fatalf("turso lookups = %d, want 1", calls)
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
	if _, err := store.Lookup(t.Context(), "mnj_anon_abc"); err != nil {
		t.Fatal(err)
	}
	if calls != 2 {
		t.Fatalf("turso lookups = %d, want 2", calls)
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
