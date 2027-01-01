package db

import (
	"context"
	"database/sql"
	"strings"
	"testing"
	"time"
)

func TestDSNAddsLibsqlSchemeWhenMissing(t *testing.T) {
	got, err := DSN("example.turso.io", "token")
	if err != nil {
		t.Fatal(err)
	}
	if got != "libsql://example.turso.io?authToken=token" {
		t.Fatalf("got %q", got)
	}
}

func TestDSNKeepsExistingScheme(t *testing.T) {
	got, err := DSN("libsql://example.turso.io", "token")
	if err != nil {
		t.Fatal(err)
	}
	if got != "libsql://example.turso.io?authToken=token" {
		t.Fatalf("got %q", got)
	}
}

func TestConfigurePoolSetsLimits(t *testing.T) {
	database, err := sql.Open("libsql", "file:mem?mode=memory")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = database.Close() })
	configurePool(database)
	if got := database.Stats().MaxOpenConnections; got != maxOpenConns {
		t.Fatalf("MaxOpenConnections = %d, want %d", got, maxOpenConns)
	}
}

func TestOpenDoesNotReturnCredentialsInError(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 100*time.Millisecond)
	defer cancel()
	_, err := Open(ctx, "libsql://example.turso.io/%zz", "dummy-turso-secret")
	if err == nil {
		t.Fatal("expected malformed Turso URL to fail")
	}
	if strings.Contains(err.Error(), "dummy-turso-secret") {
		t.Fatalf("error exposed Turso credentials: %v", err)
	}
}
