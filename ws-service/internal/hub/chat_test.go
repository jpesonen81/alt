package hub

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
)

func TestChatChannelAndUsernameRouting(t *testing.T) {
	h := New()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{InsecureSkipVerify: true})
		if err != nil {
			return
		}
		userID := r.URL.Query().Get("user")
		username := r.URL.Query().Get("name")
		channel := r.URL.Query().Get("channel")
		h.Register(userID, conn)
		if username != "" {
			h.RegisterChat(username, conn)
		}
		if channel != "" {
			h.JoinChannel(userID, channel, conn)
		}
		defer h.Unregister(userID, conn)
		defer conn.Close(websocket.StatusNormalClosure, "")
		for {
			if _, _, err := conn.Read(context.Background()); err != nil {
				return
			}
		}
	}))
	defer srv.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	aliceOne := dialChat(t, ctx, srv.URL, "user_a", "alice", "#chan")
	aliceTwo := dialChat(t, ctx, srv.URL, "user_a", "alice", "#chan")
	bob := dialChat(t, ctx, srv.URL, "user_b", "bob", "#chan")
	outside := dialChat(t, ctx, srv.URL, "user_c", "charlie", "")
	defer outside.Close(websocket.StatusNormalClosure, "done")
	waitForCount(t, h, 4)
	waitForChannelCount(t, h, "#chan", 3)

	channelPayload := []byte(`{"type":"message","target":"#chan","sender":"alice","text":"hello"}`)
	h.SendToChannel("#chan", channelPayload)
	for name, conn := range map[string]*websocket.Conn{"alice one": aliceOne, "alice two": aliceTwo, "bob": bob} {
		if got := readText(t, ctx, conn); got != string(channelPayload) {
			t.Fatalf("%s got %q", name, got)
		}
	}

	if err := aliceTwo.Close(websocket.StatusNormalClosure, "done"); err != nil {
		t.Fatal(err)
	}
	waitForChannelCount(t, h, "#chan", 2)
	h.SendToChannel("#chan", channelPayload)
	for name, conn := range map[string]*websocket.Conn{"alice one": aliceOne, "bob": bob} {
		if got := readText(t, ctx, conn); got != string(channelPayload) {
			t.Fatalf("%s got %q after disconnect", name, got)
		}
	}

	directPayload := []byte(`{"type":"message","target":"bob","sender":"alice","text":"direct"}`)
	h.SendToUsername("bob", directPayload)
	if got := readText(t, ctx, bob); got != string(directPayload) {
		t.Fatalf("bob got %q", got)
	}

	_ = aliceOne.Close(websocket.StatusNormalClosure, "done")
	_ = bob.Close(websocket.StatusNormalClosure, "done")
}

func TestChatChannelMembershipCap(t *testing.T) {
	h := New()
	results := make(chan [3]bool, 1)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{InsecureSkipVerify: true})
		if err != nil {
			return
		}
		h.Register("user_a", conn)
		defer h.Unregister("user_a", conn)
		defer conn.Close(websocket.StatusNormalClosure, "")
		joined := true
		for i := 0; i < MaxChannelsPerConn; i++ {
			if !h.JoinChannel("user_a", fmt.Sprintf("#c%d", i), conn) {
				joined = false
			}
		}
		results <- [3]bool{
			joined,
			h.JoinChannel("user_a", "#overflow", conn),
			h.JoinChannel("user_a", "#c0", conn),
		}
		for {
			if _, _, err := conn.Read(context.Background()); err != nil {
				return
			}
		}
	}))
	defer srv.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	conn := dialChat(t, ctx, srv.URL, "user_a", "alice", "")
	defer conn.Close(websocket.StatusNormalClosure, "done")

	select {
	case got := <-results:
		if !got[0] {
			t.Fatal("join failed before the per-connection cap")
		}
		if got[1] {
			t.Fatal("expected join to fail at the per-connection cap")
		}
		if !got[2] {
			t.Fatal("rejoining an existing channel should still succeed at the cap")
		}
	case <-ctx.Done():
		t.Fatal("timed out waiting for membership results")
	}
	if h.ChannelConnectionCount("#overflow") != 0 {
		t.Fatal("overflow channel should stay empty")
	}
	if h.ChannelConnectionCount("#c0") != 1 {
		t.Fatalf("existing channel connections = %d, want 1", h.ChannelConnectionCount("#c0"))
	}
}

func TestChatSubscriptionsAreConnectionScopedAndSorted(t *testing.T) {
	registry := newChatRegistry()
	alice := &websocket.Conn{}
	bob := &websocket.Conn{}
	registry.registerUser("user_a", alice)
	registry.registerUser("user_b", bob)
	registry.joinChannel("user_a", "#z", alice)
	registry.joinChannel("user_a", "#a", alice)
	registry.joinChannel("user_b", "#b", bob)

	if got := registry.subscriptions(alice); len(got) != 2 || got[0] != "#a" || got[1] != "#z" {
		t.Fatalf("alice subscriptions = %v, want [#a #z]", got)
	}
	if got := registry.subscriptions(bob); len(got) != 1 || got[0] != "#b" {
		t.Fatalf("bob subscriptions = %v, want [#b]", got)
	}
	if !registry.isJoined("user_a", "#a", alice) {
		t.Fatal("alice should be joined to #a")
	}
	if registry.isJoined("user_a", "#a", bob) {
		t.Fatal("channel membership must belong to the exact connection")
	}
	registry.leaveChannel("user_a", "#a", alice)
	if registry.isJoined("user_a", "#a", alice) {
		t.Fatal("leave should remove the connection membership")
	}
}

func dialChat(t *testing.T, ctx context.Context, httpURL, userID, username, channel string) *websocket.Conn {
	t.Helper()
	wsURL := "ws" + strings.TrimPrefix(httpURL, "http") +
		"?user=" + url.QueryEscape(userID) +
		"&name=" + url.QueryEscape(username) +
		"&channel=" + url.QueryEscape(channel)
	conn, _, err := websocket.Dial(ctx, wsURL, nil)
	if err != nil {
		t.Fatalf("dial chat: %v", err)
	}
	return conn
}

func waitForChannelCount(t *testing.T, h *Hub, channel string, want int) {
	t.Helper()
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if h.ChannelConnectionCount(channel) == want {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatalf("channel %s connections = %d, want %d", channel, h.ChannelConnectionCount(channel), want)
}
