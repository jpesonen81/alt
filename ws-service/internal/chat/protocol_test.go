package chat

import (
	"encoding/json"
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

func TestSubscriptionFrames(t *testing.T) {
	payload, err := json.Marshal(NewSubscriptions(nil))
	if err != nil {
		t.Fatal(err)
	}
	if got, want := string(payload), `{"type":"subscriptions","channels":[]}`; got != want {
		t.Fatalf("empty snapshot = %s, want %s", got, want)
	}
	membership, err := json.Marshal(NewMembership("joined", "#chan"))
	if err != nil {
		t.Fatal(err)
	}
	if got, want := string(membership), `{"type":"joined","target":"#chan"}`; got != want {
		t.Fatalf("membership = %s, want %s", got, want)
	}
	errorPayload, err := json.Marshal(NewTargetError("channel_limit", "#chan"))
	if err != nil {
		t.Fatal(err)
	}
	if got, want := string(errorPayload), `{"type":"error","error":"channel_limit","target":"#chan"}`; got != want {
		t.Fatalf("target error = %s, want %s", got, want)
	}
}

func TestControlFramePayloadRoundTrip(t *testing.T) {
	frame, err := ParseFrame([]byte(`{"type":"join","target":"#chan","payload":{"reason":"test"}}`))
	if err != nil {
		t.Fatal(err)
	}
	membership, err := json.Marshal(NewMembership("joined", frame.Target, frame.Payload))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(membership), `"payload":{"reason":"test"}`) {
		t.Fatalf("membership = %s, want echoed payload", membership)
	}

	snapshot := NewSubscriptions([]string{"#chan"})
	snapshot.Payload = json.RawMessage(`["snapshot"]`)
	snapshotPayload, err := json.Marshal(snapshot)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(snapshotPayload), `"payload":["snapshot"]`) {
		t.Fatalf("snapshot = %s, want payload", snapshotPayload)
	}

	errorFrame := NewTargetError("channel_limit", "#chan")
	errorFrame.Payload = json.RawMessage(`null`)
	errorPayload, err := json.Marshal(errorFrame)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(errorPayload), `"payload":null`) {
		t.Fatalf("error = %s, want null payload", errorPayload)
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

func TestMessagePayloadRoundTrip(t *testing.T) {
	tests := []struct {
		name    string
		payload string
	}{
		{name: "object", payload: `{"kind":"reaction","value":2}`},
		{name: "array", payload: `[1,true,null,{"label":"x"}]`},
		{name: "null", payload: `null`},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			frame, err := ParseFrame([]byte(`{"type":"message","target":"#chan","text":"hello","payload":` + test.payload + `}`))
			if err != nil {
				t.Fatal(err)
			}
			if got := string(frame.Payload); got != test.payload {
				t.Fatalf("payload = %q, want %q", got, test.payload)
			}
			encoded, err := json.Marshal(NewMessage(frame, "alice"))
			if err != nil {
				t.Fatal(err)
			}
			if !strings.Contains(string(encoded), `"payload":`+test.payload) {
				t.Fatalf("encoded message = %s, want payload %s", encoded, test.payload)
			}
		})
	}
}
