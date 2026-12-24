package config

import "testing"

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
