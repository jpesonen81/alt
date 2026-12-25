package main

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/jpesonen81/alt/ws-service/internal/auth"
	"github.com/jpesonen81/alt/ws-service/internal/config"
	"github.com/jpesonen81/alt/ws-service/internal/db"
	"github.com/jpesonen81/alt/ws-service/internal/hub"
)

type fakeGuestLookup struct {
	token  string
	userID string
	err    error
}

func (f *fakeGuestLookup) Lookup(_ context.Context, token string) (string, error) {
	f.token = token
	return f.userID, f.err
}

func TestHealthzOK(t *testing.T) {
	mux := http.NewServeMux()
	mux.HandleFunc("/healthz", func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("ok"))
	})

	req := httptest.NewRequest(http.MethodGet, "/healthz", nil)
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d", rec.Code)
	}
}

func TestWSMissingTokenUnauthorized(t *testing.T) {
	cfg := &config.Config{AllowedOrigins: []string{"http://localhost:5173"}}
	handler := wsHandler(cfg, auth.NewVerifier("sk_test_dummy"), nil, hub.New())

	req := httptest.NewRequest(http.MethodGet, "/ws", nil)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("status = %d, want 401", rec.Code)
	}
}

func TestWSInvalidTokenUnauthorized(t *testing.T) {
	cfg := &config.Config{AllowedOrigins: []string{"http://localhost:5173"}}
	handler := wsHandler(cfg, auth.NewVerifier("sk_test_dummy"), nil, hub.New())

	req := httptest.NewRequest(http.MethodGet, "/ws?token=not-a-jwt", nil)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("status = %d, want 401", rec.Code)
	}
}

func TestWSGuestTokenInvalidUnauthorized(t *testing.T) {
	cfg := &config.Config{AllowedOrigins: []string{"http://localhost:5173"}}
	guests := &fakeGuestLookup{err: db.ErrInvalidSession}
	handler := wsHandler(cfg, auth.NewVerifier("sk_test_dummy"), guests, hub.New())

	req := httptest.NewRequest(http.MethodGet, "/ws?token=mnj_anon_missing", nil)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("status = %d, want 401", rec.Code)
	}
	if guests.token != "mnj_anon_missing" {
		t.Fatalf("lookup token = %q", guests.token)
	}
}

func TestWSGuestTokenStoreFailureUnavailable(t *testing.T) {
	cfg := &config.Config{AllowedOrigins: []string{"http://localhost:5173"}}
	guests := &fakeGuestLookup{err: errors.New("turso down")}
	handler := wsHandler(cfg, auth.NewVerifier("sk_test_dummy"), guests, hub.New())

	req := httptest.NewRequest(http.MethodGet, "/ws?token=mnj_anon_x", nil)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("status = %d, want 503", rec.Code)
	}
}

func TestAuthenticateSocketGuestToken(t *testing.T) {
	guests := &fakeGuestLookup{userID: "prin_1"}
	id, err := authenticateSocket(context.Background(), "mnj_anon_abc", auth.NewVerifier("sk_test_dummy"), guests)
	if err != nil {
		t.Fatal(err)
	}
	if id != "prin_1" {
		t.Fatalf("id = %q", id)
	}
	if guests.token != "mnj_anon_abc" {
		t.Fatalf("lookup token = %q", guests.token)
	}
}

func TestAuthenticateSocketGuestTokenTrimmed(t *testing.T) {
	guests := &fakeGuestLookup{userID: "prin_1"}
	id, err := authenticateSocket(context.Background(), "  mnj_anon_abc  ", auth.NewVerifier("sk_test_dummy"), guests)
	if err != nil {
		t.Fatal(err)
	}
	if id != "prin_1" {
		t.Fatalf("id = %q", id)
	}
}

func TestAuthenticateSocketGuestMissingLookup(t *testing.T) {
	_, err := authenticateSocket(context.Background(), "mnj_anon_abc", auth.NewVerifier("sk_test_dummy"), nil)
	if !errors.Is(err, errUnauthorized) {
		t.Fatalf("err = %v, want unauthorized", err)
	}
}

func TestAuthenticateSocketGuestRevokedOrExpired(t *testing.T) {
	guests := &fakeGuestLookup{err: db.ErrInvalidSession}
	_, err := authenticateSocket(context.Background(), "mnj_anon_abc", auth.NewVerifier("sk_test_dummy"), guests)
	if !errors.Is(err, errUnauthorized) {
		t.Fatalf("err = %v, want unauthorized", err)
	}
}

func TestAuthenticateSocketGuestEmptyUserID(t *testing.T) {
	guests := &fakeGuestLookup{userID: ""}
	_, err := authenticateSocket(context.Background(), "mnj_anon_abc", auth.NewVerifier("sk_test_dummy"), guests)
	if !errors.Is(err, errUnauthorized) {
		t.Fatalf("err = %v, want unauthorized", err)
	}
}

func TestAuthenticateSocketClerkJWTDoesNotUseGuestLookup(t *testing.T) {
	guests := &fakeGuestLookup{userID: "should-not-run"}
	_, err := authenticateSocket(context.Background(), "not-a-jwt", auth.NewVerifier("sk_test_dummy"), guests)
	if !errors.Is(err, errUnauthorized) {
		t.Fatalf("err = %v, want unauthorized", err)
	}
	if guests.token != "" {
		t.Fatalf("guest lookup ran with %q", guests.token)
	}
}

func TestRecheckSocketAuthSkipsClerkTokens(t *testing.T) {
	guests := &fakeGuestLookup{userID: "should-not-run"}
	if err := recheckSocketAuth(context.Background(), "eyJhbGciOiJIUzI1NiJ9.e30.sig", auth.NewVerifier("sk_test_dummy"), guests); err != nil {
		t.Fatalf("err = %v", err)
	}
	if guests.token != "" {
		t.Fatalf("guest lookup ran with %q", guests.token)
	}
}

func TestRecheckSocketAuthRejectsRevokedGuest(t *testing.T) {
	guests := &fakeGuestLookup{err: db.ErrInvalidSession}
	err := recheckSocketAuth(context.Background(), "mnj_anon_abc", auth.NewVerifier("sk_test_dummy"), guests)
	if !errors.Is(err, errUnauthorized) {
		t.Fatalf("err = %v, want unauthorized", err)
	}
}

func TestRecheckSocketAuthKeepsStoreFailuresDistinct(t *testing.T) {
	guests := &fakeGuestLookup{err: errors.New("turso down")}
	err := recheckSocketAuth(context.Background(), "mnj_anon_abc", auth.NewVerifier("sk_test_dummy"), guests)
	if !errors.Is(err, errSessionStore) {
		t.Fatalf("err = %v, want session store", err)
	}
}

func TestRecheckSocketAuthAcceptsLivingGuest(t *testing.T) {
	guests := &fakeGuestLookup{userID: "prin_1"}
	if err := recheckSocketAuth(context.Background(), "mnj_anon_abc", auth.NewVerifier("sk_test_dummy"), guests); err != nil {
		t.Fatal(err)
	}
}

type fakeCachedGuestLookup struct {
	fakeGuestLookup
	cachedCalls int
}

func (f *fakeCachedGuestLookup) LookupCached(ctx context.Context, token string) (string, error) {
	f.cachedCalls++
	return f.Lookup(ctx, token)
}

func TestRecheckSocketAuthUsesCachedLookup(t *testing.T) {
	guests := &fakeCachedGuestLookup{fakeGuestLookup: fakeGuestLookup{userID: "prin_1"}}
	if err := recheckSocketAuth(context.Background(), "mnj_anon_abc", auth.NewVerifier("sk_test_dummy"), guests); err != nil {
		t.Fatal(err)
	}
	if guests.cachedCalls != 1 {
		t.Fatalf("cached lookups = %d, want 1", guests.cachedCalls)
	}
}
