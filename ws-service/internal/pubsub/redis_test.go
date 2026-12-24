package pubsub

import (
	"encoding/json"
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
