package config

import (
	"bufio"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strings"
)

// Config holds process configuration parsed from the environment.
type Config struct {
	Port           string
	ClerkSecretKey string
	RedisURL       string
	TursoURL       string
	TursoToken     string
	AllowedOrigins []string
	SentryDSN      string
	AppEnv         string
}

// Load reads and validates required environment variables.
// Local runs fill missing values from the nearest repo-root .dev.vars file
// without overriding variables already present in the process environment.
func Load() (*Config, error) {
	loadLocalDevVars()

	cfg := &Config{
		Port:           getenv("PORT", "8080"),
		ClerkSecretKey: strings.TrimSpace(os.Getenv("CLERK_SECRET_KEY")),
		RedisURL:       strings.TrimSpace(os.Getenv("UPSTASH_REDIS_URL")),
		TursoURL:       strings.TrimSpace(os.Getenv("TURSO_DATABASE_URL")),
		TursoToken:     strings.TrimSpace(os.Getenv("TURSO_AUTH_TOKEN")),
		SentryDSN:      strings.TrimSpace(os.Getenv("SENTRY_DSN")),
		AppEnv:         getenv("APP_ENV", "development"),
	}

	origins, err := parseOrigins(os.Getenv("ALLOWED_ORIGINS"))
	if err != nil {
		return nil, err
	}
	cfg.AllowedOrigins = origins

	var missing []string
	if cfg.ClerkSecretKey == "" {
		missing = append(missing, "CLERK_SECRET_KEY")
	}
	if cfg.RedisURL == "" {
		missing = append(missing, "UPSTASH_REDIS_URL")
	}
	if cfg.TursoURL == "" {
		missing = append(missing, "TURSO_DATABASE_URL")
	}
	if cfg.TursoToken == "" {
		missing = append(missing, "TURSO_AUTH_TOKEN")
	}
	if len(cfg.AllowedOrigins) == 0 {
		missing = append(missing, "ALLOWED_ORIGINS")
	}
	if len(missing) > 0 {
		return nil, fmt.Errorf("missing required environment variables: %s", strings.Join(missing, ", "))
	}

	redisURL, err := url.Parse(cfg.RedisURL)
	if err != nil {
		return nil, errors.New("UPSTASH_REDIS_URL is invalid")
	}
	if redisURL.Scheme != "rediss" {
		return nil, fmt.Errorf("UPSTASH_REDIS_URL must use TLS (rediss://)")
	}

	return cfg, nil
}

func getenv(key, fallback string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return fallback
}

func loadLocalDevVars() {
	path := findDevVars()
	if path == "" {
		return
	}
	file, err := os.Open(path)
	if err != nil {
		return
	}
	defer file.Close()

	scanner := bufio.NewScanner(file)
	for scanner.Scan() {
		key, value, ok := parseDevVarLine(scanner.Text())
		if !ok {
			continue
		}
		if strings.TrimSpace(os.Getenv(key)) == "" {
			_ = os.Setenv(key, value)
		}
	}
}

func findDevVars() string {
	dir, err := os.Getwd()
	if err != nil {
		return ""
	}
	for i := 0; i < 6; i++ {
		candidate := filepath.Join(dir, ".dev.vars")
		if info, err := os.Stat(candidate); err == nil && !info.IsDir() {
			return candidate
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			break
		}
		dir = parent
	}
	return ""
}

func parseDevVarLine(raw string) (string, string, bool) {
	line := strings.TrimSpace(raw)
	if line == "" || strings.HasPrefix(line, "#") {
		return "", "", false
	}
	eq := strings.IndexByte(line, '=')
	if eq <= 0 {
		return "", "", false
	}
	key := strings.TrimSpace(line[:eq])
	value := strings.TrimSpace(line[eq+1:])
	if len(value) >= 2 {
		if (value[0] == '"' && value[len(value)-1] == '"') || (value[0] == '\'' && value[len(value)-1] == '\'') {
			value = value[1 : len(value)-1]
		}
	}
	if key == "" {
		return "", "", false
	}
	return key, value, true
}

func parseOrigins(raw string) ([]string, error) {
	parts := strings.Split(raw, ",")
	out := make([]string, 0, len(parts))
	seen := make(map[string]struct{}, len(parts))
	for _, part := range parts {
		origin := strings.TrimSpace(part)
		if origin == "" {
			continue
		}
		pattern, err := originPattern(origin)
		if err != nil {
			return nil, err
		}
		if _, ok := seen[pattern]; ok {
			continue
		}
		seen[pattern] = struct{}{}
		out = append(out, pattern)
	}
	return out, nil
}

// originPattern converts an allowed origin into a coder/websocket OriginPatterns
// entry. Patterns that include a scheme are matched against "scheme://host".
func originPattern(origin string) (string, error) {
	if strings.Contains(origin, "://") {
		u, err := url.Parse(origin)
		if err != nil || u.Scheme == "" || u.Host == "" {
			return "", fmt.Errorf("ALLOWED_ORIGINS contains an invalid origin %q", origin)
		}
		return u.Scheme + "://" + u.Host, nil
	}
	return origin, nil
}
