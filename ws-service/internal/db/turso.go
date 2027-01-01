package db

import (
	"context"
	"database/sql"
	"errors"
	"net/url"
	"strings"

	"time"

	_ "github.com/tursodatabase/libsql-client-go/libsql"
)

const (
	maxOpenConns    = 4
	maxIdleConns    = 2
	connMaxLifetime = 30 * time.Minute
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
		return nil, errors.New("open turso: driver rejected DSN")
	}
	configurePool(db)
	if err := db.PingContext(ctx); err != nil {
		_ = db.Close()
		return nil, errors.New("ping turso: connectivity check failed")
	}
	return db, nil
}

// DSN builds the libSQL connection string required by the driver.
func DSN(tursoURL, tursoToken string) (string, error) {
	tursoURL = strings.TrimSpace(tursoURL)
	tursoToken = strings.TrimSpace(tursoToken)
	if tursoURL == "" || tursoToken == "" {
		return "", errors.New("turso url and auth token are required")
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

func configurePool(db *sql.DB) {
	db.SetMaxOpenConns(maxOpenConns)
	db.SetMaxIdleConns(maxIdleConns)
	db.SetConnMaxLifetime(connMaxLifetime)
}

// Query is a thin helper around database/sql for future owner-scoped reads.
func Query(ctx context.Context, db *sql.DB, query string, args ...any) (*sql.Rows, error) {
	return db.QueryContext(ctx, query, args...)
}
