package db

import (
	"context"
	"database/sql"
	"fmt"
	"net/url"
	"strings"

	_ "github.com/tursodatabase/libsql-client-go/libsql"
)

// Open constructs a Turso/libSQL DSN, opens the database, and verifies
// connectivity with PingContext.
func Open(ctx context.Context, tursoURL, tursoToken string) (*sql.DB, error) {
	dsn, err := DSN(tursoURL, tursoToken)
	if err != nil {
		return nil, err
	}

	db, err := sql.Open("libsql", dsn)
	if err != nil {
		return nil, fmt.Errorf("open turso: %w", err)
	}
	if err := db.PingContext(ctx); err != nil {
		_ = db.Close()
		return nil, fmt.Errorf("ping turso: %w", err)
	}
	return db, nil
}

// DSN builds the libSQL connection string required by the driver.
func DSN(tursoURL, tursoToken string) (string, error) {
	tursoURL = strings.TrimSpace(tursoURL)
	tursoToken = strings.TrimSpace(tursoToken)
	if tursoURL == "" || tursoToken == "" {
		return "", fmt.Errorf("turso url and auth token are required")
	}
	if !strings.Contains(tursoURL, "://") {
		tursoURL = "libsql://" + tursoURL
	}
	sep := "?"
	if strings.Contains(tursoURL, "?") {
		sep = "&"
	}
	return tursoURL + sep + "authToken=" + url.QueryEscape(tursoToken), nil
}

// Query is a thin helper around database/sql for future owner-scoped reads.
func Query(ctx context.Context, db *sql.DB, query string, args ...any) (*sql.Rows, error) {
	return db.QueryContext(ctx, query, args...)
}
