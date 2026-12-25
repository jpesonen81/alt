package db

import (
	"database/sql"
	"testing"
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
