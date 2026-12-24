package hub

import (
	"context"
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
