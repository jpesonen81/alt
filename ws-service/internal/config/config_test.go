package config

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestOriginPatternKeepsSchemeAndHost(t *testing.T) {
	got, err := originPattern("https://munjuttu-frontend.munjuttu.workers.dev/path")
	if err != nil {
		t.Fatal(err)
	}
	if got != "https://munjuttu-frontend.munjuttu.workers.dev" {
		t.Fatalf("got %q", got)
	}
}

func TestParseOriginsSplitsCommaList(t *testing.T) {
	got, err := parseOrigins(" https://a.example, http://localhost:5173 ")
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 2 || got[0] != "https://a.example" || got[1] != "http://localhost:5173" {
		t.Fatalf("got %#v", got)
	}
}

func TestParseDevVarLine(t *testing.T) {
	key, value, ok := parseDevVarLine(` UPSTASH_REDIS_URL="rediss://default:secret@example:6379" `)
	if !ok || key != "UPSTASH_REDIS_URL" || value != "rediss://default:secret@example:6379" {
		t.Fatalf("got %q %q %v", key, value, ok)
	}
	if _, _, ok := parseDevVarLine("# comment"); ok {
		t.Fatal("expected comment to be ignored")
	}
}

func TestLoadReadsParentDevVarsWithoutOverride(t *testing.T) {
	root := t.TempDir()
	child := filepath.Join(root, "ws-service")
	if err := os.Mkdir(child, 0o755); err != nil {
		t.Fatal(err)
	}
	contents := "" +
		"CLERK_SECRET_KEY=from-file\n" +
		"UPSTASH_REDIS_URL=rediss://default:secret@example:6379\n" +
		"TURSO_DATABASE_URL=libsql://example.turso.io\n" +
		"TURSO_AUTH_TOKEN=from-file\n" +
		"ALLOWED_ORIGINS=http://localhost:5173\n"
	if err := os.WriteFile(filepath.Join(root, ".dev.vars"), []byte(contents), 0o600); err != nil {
		t.Fatal(err)
	}

	t.Chdir(child)
	t.Setenv("CLERK_SECRET_KEY", "from-env")
	t.Setenv("UPSTASH_REDIS_URL", "")
	t.Setenv("TURSO_DATABASE_URL", "")
	t.Setenv("TURSO_AUTH_TOKEN", "")
	t.Setenv("ALLOWED_ORIGINS", "")
	t.Setenv("PORT", "")

	cfg, err := Load()
	if err != nil {
		t.Fatal(err)
	}
	if cfg.ClerkSecretKey != "from-env" {
		t.Fatalf("expected process env to win, got %q", cfg.ClerkSecretKey)
	}
	if cfg.RedisURL != "rediss://default:secret@example:6379" {
		t.Fatalf("expected redis url from .dev.vars, got %q", cfg.RedisURL)
	}
	if cfg.TursoToken != "from-file" {
		t.Fatalf("expected turso token from .dev.vars, got %q", cfg.TursoToken)
	}
}

func TestLoadRedisParseErrorDoesNotExposeCredentials(t *testing.T) {
	t.Setenv("CLERK_SECRET_KEY", "dummy-clerk")
	t.Setenv("UPSTASH_REDIS_URL", "rediss://default:dummy-redis-secret@example:6379/%zz")
	t.Setenv("TURSO_DATABASE_URL", "libsql://example.turso.io")
	t.Setenv("TURSO_AUTH_TOKEN", "dummy-turso-secret")
	t.Setenv("ALLOWED_ORIGINS", "http://localhost:5173")

	_, err := Load()
	if err == nil {
		t.Fatal("expected malformed Redis URL to fail")
	}
	if strings.Contains(err.Error(), "dummy-redis-secret") {
		t.Fatalf("error exposed Redis credentials: %v", err)
	}
}
