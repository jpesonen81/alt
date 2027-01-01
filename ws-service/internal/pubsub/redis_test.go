package pubsub

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestEventJSONSchema(t *testing.T) {
	raw := []byte(`{"target_user_id":"user_123","event_type":"NOTIFICATION","data":{"ok":true}}`)
	var event Event
	if err := json.Unmarshal(raw, &event); err != nil {
		t.Fatal(err)
	}
	if event.TargetUserID != "user_123" || event.EventType != "NOTIFICATION" {
		t.Fatalf("unexpected event: %+v", event)
	}
	if string(event.Data) != `{"ok":true}` {
		t.Fatalf("data = %s", event.Data)
	}
}

func TestNewSubscriberParseErrorDoesNotExposeCredentials(t *testing.T) {
	_, err := NewSubscriber("rediss://default:dummy-redis-secret@example:6379/%zz", nil)
	if err == nil {
		t.Fatal("expected malformed Redis URL to fail")
	}
	if strings.Contains(err.Error(), "dummy-redis-secret") {
		t.Fatalf("error exposed Redis credentials: %v", err)
	}
}
