package observe

import (
	"strings"
	"testing"

	"github.com/getsentry/sentry-go"
)

func TestScrubQueryRedactsToken(t *testing.T) {
	got := scrubQuery("token=secret&foo=1")
	if got != "foo=1&token=%5BFiltered%5D" && got != "token=%5BFiltered%5D&foo=1" {
		t.Fatalf("scrubQuery = %q", got)
	}
}

func TestScrubQueryRedactsEncodedTokenOnParseError(t *testing.T) {
	got := scrubQuery("%74oken=secret&bad=%zz")
	if got != filtered {
		t.Fatalf("scrubQuery = %q, want %q", got, filtered)
	}
}

func TestScrubQueryLeavesUnrelatedQueries(t *testing.T) {
	got := scrubQuery("foo=1")
	if got != "foo=1" {
		t.Fatalf("scrubQuery = %q", got)
	}
}

func TestScrubLogBodyLeavesPlainMessages(t *testing.T) {
	got := scrubLogBody("ws_gateway_started")
	if got != "ws_gateway_started" {
		t.Fatalf("scrubLogBody = %q", got)
	}
}

func TestScrubLogBodyRedactsTokenQuery(t *testing.T) {
	got := scrubLogBody("token=secret&foo=1")
	if got != "foo=1&token=%5BFiltered%5D" && got != "token=%5BFiltered%5D&foo=1" {
		t.Fatalf("scrubLogBody = %q", got)
	}
}

func TestScrubLogBodyRedactsTokenInURL(t *testing.T) {
	got := scrubLogBody("https://munjuttu-ws.onrender.com/ws?token=secret")
	if got != "https://munjuttu-ws.onrender.com/ws?token=%5BFiltered%5D" {
		t.Fatalf("scrubLogBody = %q", got)
	}
}

func TestScrubQueryRedactsAuthToken(t *testing.T) {
	got := scrubQuery("authToken=dummy-turso-secret&foo=1")
	if strings.Contains(got, "dummy-turso-secret") {
		t.Fatalf("scrubQuery exposed authToken: %q", got)
	}
}

func TestScrubURLRedactsUserinfo(t *testing.T) {
	got := scrubURL("rediss://default:dummy-redis-secret@example:6379")
	if strings.Contains(got, "dummy-redis-secret") {
		t.Fatalf("scrubURL exposed userinfo: %q", got)
	}
}

func TestScrubEventRedactsMessageAndException(t *testing.T) {
	event := &sentry.Event{
		Message: `parse "rediss://default:dummy-redis-secret@example:6379/%zz": invalid`,
		Exception: []sentry.Exception{{
			Value: "libsql://example.turso.io?authToken=dummy-turso-secret",
		}},
	}
	scrubEvent(event, nil)
	if strings.Contains(event.Message, "dummy-redis-secret") {
		t.Fatalf("event message exposed credentials: %q", event.Message)
	}
	if strings.Contains(event.Exception[0].Value, "dummy-turso-secret") {
		t.Fatalf("exception exposed credentials: %q", event.Exception[0].Value)
	}
}

func TestScrubLogBodyPreservesNetworkError(t *testing.T) {
	raw := `Get "https://example.com/ws": dial tcp 127.0.0.1:443: connect: connection refused`
	if got := scrubLogBody(raw); got != raw {
		t.Fatalf("scrubLogBody changed a network error: %q", got)
	}
}

func TestScrubLogBodyPreservesUnrelatedAssignmentText(t *testing.T) {
	raw := "retry after foo=bar baz"
	if got := scrubLogBody(raw); got != raw {
		t.Fatalf("scrubLogBody re-encoded unrelated text: %q", got)
	}
}

func TestScrubLogBodyRedactsEmbeddedURLWithoutDroppingContext(t *testing.T) {
	raw := `parse "rediss://default:dummy-redis-secret@example:6379/%zz": invalid`
	got := scrubLogBody(raw)
	if strings.Contains(got, "dummy-redis-secret") {
		t.Fatalf("scrubLogBody exposed credentials: %q", got)
	}
	if !strings.Contains(got, "invalid") || !strings.Contains(got, "parse") {
		t.Fatalf("scrubLogBody dropped error context: %q", got)
	}
}
