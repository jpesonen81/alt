package observe

import "testing"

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
