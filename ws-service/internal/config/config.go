package config

import (
	"fmt"
	"net/url"
	"os"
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
}

// Load reads and validates required environment variables.
func Load() (*Config, error) {
	cfg := &Config{
		Port:           getenv("PORT", "8080"),
		ClerkSecretKey: strings.TrimSpace(os.Getenv("CLERK_SECRET_KEY")),
		RedisURL:       strings.TrimSpace(os.Getenv("UPSTASH_REDIS_URL")),
		TursoURL:       strings.TrimSpace(os.Getenv("TURSO_DATABASE_URL")),
		TursoToken:     strings.TrimSpace(os.Getenv("TURSO_AUTH_TOKEN")),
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
		return nil, fmt.Errorf("UPSTASH_REDIS_URL is invalid: %w", err)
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
