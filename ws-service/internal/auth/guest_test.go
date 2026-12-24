package auth

import "testing"

func TestIsGuestToken(t *testing.T) {
	if !IsGuestToken("mnj_anon_abc") {
		t.Fatal("expected guest prefix to match")
	}
	if !IsGuestToken("  mnj_anon_abc") {
		t.Fatal("expected trimmed guest prefix to match")
	}
	if IsGuestToken("eyJhbGciOiJIUzI1NiJ9.e30.sig") {
		t.Fatal("Clerk JWT must not look like a guest token")
	}
	if IsGuestToken("") {
		t.Fatal("empty token is not a guest token")
	}
}

func TestHashTokenSHA256Hex(t *testing.T) {
	got := HashToken("mnj_anon_test")
	const want = "da9984d9773d2700ac95fae929571636229e1607b214269f9ccd57f0cf356e31"
	if got != want {
		t.Fatalf("hash = %q, want %q", got, want)
	}
	if len(got) != 64 {
		t.Fatalf("hash length = %d, want 64", len(got))
	}
}
