package chat

import (
	"strings"
	"testing"
)

func TestParseFrameSupportsChannelsAndUsernames(t *testing.T) {
	frame, err := ParseFrame([]byte(`{"type":"message","target":"#SomeChan","text":" hello "}`))
	if err != nil {
		t.Fatal(err)
	}
	if frame.Target != "#SomeChan" || frame.Text != "hello" {
		t.Fatalf("frame = %#v", frame)
	}

	frame, err = ParseFrame([]byte(`{"type":"message","target":" Alice ","text":"hi"}`))
	if err != nil {
		t.Fatal(err)
	}
	if frame.Target != "alice" {
		t.Fatalf("target = %q, want alice", frame.Target)
	}
}

func TestParseFrameRejectsInvalidInput(t *testing.T) {
	tests := []struct {
		name string
		data string
	}{
		{name: "json", data: `{`},
		{name: "target", data: `{"type":"message","target":"not a target","text":"hi"}`},
		{name: "reserved username", data: `{"type":"message","target":"anonymous","text":"hi"}`},
		{name: "channel join", data: `{"type":"join","target":"alice"}`},
		{name: "empty text", data: `{"type":"message","target":"#chan","text":" "}`},
		{name: "long text", data: `{"type":"message","target":"#chan","text":"` + strings.Repeat("x", MaxTextRunes+1) + `"}`},
		{name: "type", data: `{"type":"other","target":"#chan"}`},
		{name: "size", data: strings.Repeat("x", MaxFrameBytes+1)},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			if _, err := ParseFrame([]byte(test.data)); err == nil {
				t.Fatal("expected an error")
			}
		})
	}
}

func TestNewMessageUsesSafeSender(t *testing.T) {
	frame := Frame{Type: "message", Target: "#chan", Text: "hello"}
	if got := NewMessage(frame, "Alice").Sender; got != "alice" {
		t.Fatalf("sender = %q, want alice", got)
	}
	if IsUsername(AnonymousSender) {
		t.Fatal("anonymous must not be a routable username")
	}
	if got := NewMessage(frame, "principal:internal").Sender; got != AnonymousSender {
		t.Fatalf("sender = %q, want %q", got, AnonymousSender)
	}
	if got := NewMessage(frame, "").Sender; got != AnonymousSender {
		t.Fatalf("sender = %q, want %q", got, AnonymousSender)
	}
	if got := NewMessage(frame, AnonymousSender).Sender; got != AnonymousSender {
		t.Fatalf("sender = %q, want %q", got, AnonymousSender)
	}
}
