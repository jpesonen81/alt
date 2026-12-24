package db

import "testing"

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
