package main

import (
	"context"
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/jpesonen81/alt/ws-service/internal/auth"
	"github.com/jpesonen81/alt/ws-service/internal/chat"
	"github.com/jpesonen81/alt/ws-service/internal/config"
	"github.com/jpesonen81/alt/ws-service/internal/db"
	"github.com/jpesonen81/alt/ws-service/internal/hub"
)

type chatGuest struct {
	userID   string
	username string
}

type chatGuestLookup struct {
	guests map[string]chatGuest
}

func (f *chatGuestLookup) Lookup(_ context.Context, token string) (string, error) {
	guest, ok := f.guests[token]
	if !ok {
		return "", db.ErrInvalidSession
	}
	return guest.userID, nil
}

func (f *chatGuestLookup) LookupChatUsername(_ context.Context, token, _ string) (string, error) {
	guest, ok := f.guests[token]
	if !ok {
		return "", db.ErrInvalidSession
	}
	return guest.username, nil
}

func TestWSChatChannelAndDirectMessages(t *testing.T) {
	guests := &chatGuestLookup{guests: map[string]chatGuest{
		"mnj_anon_alice": {userID: "prin_a", username: "alice"},
		"mnj_anon_bob":   {userID: "prin_b", username: "bob"},
	}}
	h := hub.New()
	cfg := &config.Config{AllowedOrigins: []string{"http://localhost"}}
	srv := httptest.NewServer(wsHandler(cfg, auth.NewVerifier("sk_test_dummy"), guests, h))
	defer srv.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	alice := dialChatSocket(t, ctx, srv.URL, "mnj_anon_alice")
	defer alice.Close(websocket.StatusNormalClosure, "done")
	bob := dialChatSocket(t, ctx, srv.URL, "mnj_anon_bob")
	defer bob.Close(websocket.StatusNormalClosure, "done")
	waitForSocketUsers(t, h, "prin_a", "prin_b")

	writeChatFrame(t, ctx, alice, `{"type":"join","target":"#chan"}`)
	assertChatMembership(t, ctx, alice, "joined", "#chan")
	writeChatFrame(t, ctx, bob, `{"type":"join","target":"#chan"}`)
	assertChatMembership(t, ctx, bob, "joined", "#chan")
	waitForChannelSockets(t, h, "#chan", 2)
	writeChatFrame(t, ctx, alice, `{"type":"message","target":"#chan","text":"hello channel","payload":{"kind":"test","n":1}}`)
	assertChatMessage(t, ctx, alice, "#chan", "alice", "hello channel", `{"kind":"test","n":1}`)
	assertChatMessage(t, ctx, bob, "#chan", "alice", "hello channel", `{"kind":"test","n":1}`)

	writeChatFrame(t, ctx, alice, `{"type":"message","target":"bob","text":"hello bob","payload":["dm",1]}`)
	assertChatMessage(t, ctx, bob, "bob", "alice", "hello bob", `["dm",1]`)
	assertChatMessage(t, ctx, alice, "bob", "alice", "hello bob", `["dm",1]`)
}

func TestWSChatMultipleSubscriptions(t *testing.T) {
	guests := &chatGuestLookup{guests: map[string]chatGuest{
		"mnj_anon_alice": {userID: "prin_a", username: "alice"},
	}}
	h := hub.New()
	cfg := &config.Config{AllowedOrigins: []string{"http://localhost"}}
	srv := httptest.NewServer(wsHandler(cfg, auth.NewVerifier("sk_test_dummy"), guests, h))
	defer srv.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	alice := dialChatSocket(t, ctx, srv.URL, "mnj_anon_alice")
	defer alice.Close(websocket.StatusNormalClosure, "done")

	writeChatFrame(t, ctx, alice, `{"type":"join","target":"#one","payload":{"reason":"join"}}`)
	assertChatMembership(t, ctx, alice, "joined", "#one", `{"reason":"join"}`)
	writeChatFrame(t, ctx, alice, `{"type":"join","target":"#one"}`)
	assertChatMembership(t, ctx, alice, "joined", "#one")
	writeChatFrame(t, ctx, alice, `{"type":"join","target":"#two"}`)
	assertChatMembership(t, ctx, alice, "joined", "#two")
	writeChatFrame(t, ctx, alice, `{"type":"leave","target":"#one","payload":["leave"]}`)
	assertChatMembership(t, ctx, alice, "left", "#one", `["leave"]`)
	writeChatFrame(t, ctx, alice, `{"type":"leave","target":"#one"}`)
	assertChatMembership(t, ctx, alice, "left", "#one")

	writeChatFrame(t, ctx, alice, `{"type":"message","target":"#one","text":"too late","payload":{"late":true}}`)
	assertChatTargetError(t, ctx, alice, "not_joined", "#one", `{"late":true}`)
	writeChatFrame(t, ctx, alice, `{"type":"message","target":"#two","text":"still subscribed"}`)
	assertChatMessage(t, ctx, alice, "#two", "alice", "still subscribed")
}

func TestWSSelfDirectMessageReachesOtherSocket(t *testing.T) {
	guests := &chatGuestLookup{guests: map[string]chatGuest{
		"mnj_anon_alice": {userID: "prin_a", username: "alice"},
	}}
	h := hub.New()
	cfg := &config.Config{AllowedOrigins: []string{"http://localhost"}}
	srv := httptest.NewServer(wsHandler(cfg, auth.NewVerifier("sk_test_dummy"), guests, h))
	defer srv.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	aliceOne := dialChatSocket(t, ctx, srv.URL, "mnj_anon_alice")
	defer aliceOne.Close(websocket.StatusNormalClosure, "done")
	aliceTwo := dialChatSocket(t, ctx, srv.URL, "mnj_anon_alice")
	defer aliceTwo.Close(websocket.StatusNormalClosure, "done")
	waitForUserSockets(t, h, "prin_a", 2)

	writeChatFrame(t, ctx, aliceOne, `{"type":"message","target":"alice","text":"note to self"}`)
	assertChatMessage(t, ctx, aliceOne, "alice", "alice", "note to self")
	assertChatMessage(t, ctx, aliceTwo, "alice", "alice", "note to self")
	assertNoChatFrame(t, aliceOne)
}

func TestWSChatErrorsStayOnSendingSocket(t *testing.T) {
	guests := &chatGuestLookup{guests: map[string]chatGuest{
		"mnj_anon_alice": {userID: "prin_a", username: "alice"},
	}}
	h := hub.New()
	cfg := &config.Config{AllowedOrigins: []string{"http://localhost"}}
	srv := httptest.NewServer(wsHandler(cfg, auth.NewVerifier("sk_test_dummy"), guests, h))
	defer srv.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	aliceOne := dialChatSocket(t, ctx, srv.URL, "mnj_anon_alice")
	defer aliceOne.Close(websocket.StatusNormalClosure, "done")
	aliceTwo := dialChatSocket(t, ctx, srv.URL, "mnj_anon_alice")
	defer aliceTwo.Close(websocket.StatusNormalClosure, "done")
	waitForUserSockets(t, h, "prin_a", 2)

	writeChatFrame(t, ctx, aliceOne, `{`)
	assertChatError(t, ctx, aliceOne, "invalid_message")
	assertNoChatFrame(t, aliceTwo)
}

func dialChatSocket(t *testing.T, ctx context.Context, httpURL, token string) *websocket.Conn {
	t.Helper()
	wsURL := "ws" + strings.TrimPrefix(httpURL, "http") + "/ws?token=" + token
	conn, _, err := websocket.Dial(ctx, wsURL, nil)
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	_, data, err := conn.Read(ctx)
	if err != nil {
		t.Fatalf("read subscription snapshot: %v", err)
	}
	var snapshot chat.SubscriptionsFrame
	if err := json.Unmarshal(data, &snapshot); err != nil {
		t.Fatalf("decode subscription snapshot: %v", err)
	}
	if snapshot.Type != "subscriptions" || snapshot.Channels == nil || len(snapshot.Channels) != 0 {
		t.Fatalf("snapshot = %#v, want an empty subscriptions frame", snapshot)
	}
	return conn
}

func writeChatFrame(t *testing.T, ctx context.Context, conn *websocket.Conn, frame string) {
	t.Helper()
	if err := conn.Write(ctx, websocket.MessageText, []byte(frame)); err != nil {
		t.Fatalf("write frame: %v", err)
	}
}

func assertChatMessage(t *testing.T, ctx context.Context, conn *websocket.Conn, target, sender, text string, wantPayload ...string) {
	t.Helper()
	_, data, err := conn.Read(ctx)
	if err != nil {
		t.Fatalf("read message: %v", err)
	}
	var message chat.Message
	if err := json.Unmarshal(data, &message); err != nil {
		t.Fatalf("decode message: %v", err)
	}
	if message.Target != target || message.Sender != sender || message.Text != text {
		t.Fatalf("message = %#v, want target=%q sender=%q text=%q", message, target, sender, text)
	}
	if len(wantPayload) > 0 && string(message.Payload) != wantPayload[0] {
		t.Fatalf("message payload = %s, want %s", message.Payload, wantPayload[0])
	}
}

func assertChatMembership(t *testing.T, ctx context.Context, conn *websocket.Conn, kind, target string, wantPayload ...string) {
	t.Helper()
	_, data, err := conn.Read(ctx)
	if err != nil {
		t.Fatalf("read membership: %v", err)
	}
	var frame chat.MembershipFrame
	if err := json.Unmarshal(data, &frame); err != nil {
		t.Fatalf("decode membership: %v", err)
	}
	if frame.Type != kind || frame.Target != target {
		t.Fatalf("membership = %#v, want type=%q target=%q", frame, kind, target)
	}
	if len(wantPayload) > 0 && string(frame.Payload) != wantPayload[0] {
		t.Fatalf("membership payload = %s, want %s", frame.Payload, wantPayload[0])
	}
}

func assertChatError(t *testing.T, ctx context.Context, conn *websocket.Conn, code string) {
	t.Helper()
	_, data, err := conn.Read(ctx)
	if err != nil {
		t.Fatalf("read error: %v", err)
	}
	var frame chat.ErrorFrame
	if err := json.Unmarshal(data, &frame); err != nil {
		t.Fatalf("decode error: %v", err)
	}
	if frame.Type != "error" || frame.Error != code {
		t.Fatalf("error = %#v, want %q", frame, code)
	}
}

func assertChatTargetError(t *testing.T, ctx context.Context, conn *websocket.Conn, code, target string, wantPayload ...string) {
	t.Helper()
	_, data, err := conn.Read(ctx)
	if err != nil {
		t.Fatalf("read target error: %v", err)
	}
	var frame chat.ErrorFrame
	if err := json.Unmarshal(data, &frame); err != nil {
		t.Fatalf("decode target error: %v", err)
	}
	if frame.Type != "error" || frame.Error != code || frame.Target != target {
		t.Fatalf("error = %#v, want code=%q target=%q", frame, code, target)
	}
	if len(wantPayload) > 0 && string(frame.Payload) != wantPayload[0] {
		t.Fatalf("error payload = %s, want %s", frame.Payload, wantPayload[0])
	}
}

func assertNoChatFrame(t *testing.T, conn *websocket.Conn) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 250*time.Millisecond)
	defer cancel()
	if _, data, err := conn.Read(ctx); err == nil {
		t.Fatalf("unexpected frame %q", data)
	}
}

func waitForUserSockets(t *testing.T, h *hub.Hub, userID string, want int) {
	t.Helper()
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if h.UserConnectionCount(userID) == want {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatalf("user %s sockets = %d, want %d", userID, h.UserConnectionCount(userID), want)
}

func waitForSocketUsers(t *testing.T, h *hub.Hub, userIDs ...string) {
	t.Helper()
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		ready := true
		for _, userID := range userIDs {
			if h.UserConnectionCount(userID) != 1 {
				ready = false
			}
		}
		if ready {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("socket users did not register")
}

func waitForChannelSockets(t *testing.T, h *hub.Hub, channel string, want int) {
	t.Helper()
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if h.ChannelConnectionCount(channel) == want {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatalf("channel %s did not reach %d sockets", channel, want)
}
