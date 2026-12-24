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
