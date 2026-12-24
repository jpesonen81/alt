package main

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/jpesonen81/alt/ws-service/internal/auth"
	"github.com/jpesonen81/alt/ws-service/internal/config"
	"github.com/jpesonen81/alt/ws-service/internal/hub"
)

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
	handler := wsHandler(cfg, auth.NewVerifier("sk_test_dummy"), hub.New())

	req := httptest.NewRequest(http.MethodGet, "/ws", nil)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("status = %d, want 401", rec.Code)
	}
}

func TestWSInvalidTokenUnauthorized(t *testing.T) {
	cfg := &config.Config{AllowedOrigins: []string{"http://localhost:5173"}}
	handler := wsHandler(cfg, auth.NewVerifier("sk_test_dummy"), hub.New())

	req := httptest.NewRequest(http.MethodGet, "/ws?token=not-a-jwt", nil)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("status = %d, want 401", rec.Code)
	}
}
