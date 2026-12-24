package db

import (
	"database/sql"
	"errors"
	"testing"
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

func TestIsoNowMatchesJSMillis(t *testing.T) {
	got := isoNow()
	if len(got) != len("2026-12-24T21:00:00.000Z") {
		t.Fatalf("isoNow = %q, unexpected length", got)
	}
	if got[len(got)-1] != 'Z' {
		t.Fatalf("isoNow = %q, want UTC Z", got)
	}
}
