package hub

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"
)

func TestHubConcurrentRegisterUnregisterAndRouting(t *testing.T) {
	h := New()

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{InsecureSkipVerify: true})
		if err != nil {
			return
		}
		userID := r.URL.Query().Get("user")
		h.Register(userID, conn)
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

	const users = 4
	const tabs = 3
	clients := make([][]*websocket.Conn, users)

	var wg sync.WaitGroup
	for u := 0; u < users; u++ {
		clients[u] = make([]*websocket.Conn, tabs)
		for tab := 0; tab < tabs; tab++ {
			wg.Add(1)
			go func(u, tab int) {
				defer wg.Done()
				conn := dial(t, ctx, srv.URL, userID(u))
				clients[u][tab] = conn
			}(u, tab)
		}
	}
	wg.Wait()
	waitForCount(t, h, users*tabs)

	if got := h.ConnectionCount(); got != users*tabs {
		t.Fatalf("connection count = %d, want %d", got, users*tabs)
	}
	for u := 0; u < users; u++ {
		if got := h.UserConnectionCount(userID(u)); got != tabs {
			t.Fatalf("user %s connections = %d, want %d", userID(u), got, tabs)
		}
	}

	targetPayload := []byte(`{"event_type":"NOTIFICATION"}`)
	h.SendToUser(userID(1), targetPayload)
	for tab := 0; tab < tabs; tab++ {
		got := readText(t, ctx, clients[1][tab])
		if got != string(targetPayload) {
			t.Fatalf("user_1 tab %d got %q", tab, got)
		}
	}

	broadcastPayload := []byte(`{"event_type":"DATA_SYNC"}`)
	h.Broadcast(broadcastPayload)
	for u := 0; u < users; u++ {
		for tab := 0; tab < tabs; tab++ {
			got := readText(t, ctx, clients[u][tab])
			if got != string(broadcastPayload) {
				t.Fatalf("broadcast user %d tab %d got %q", u, tab, got)
			}
		}
	}

	var unreg sync.WaitGroup
	for u := 0; u < users; u++ {
		unreg.Add(1)
		go func(u int) {
			defer unreg.Done()
			_ = clients[u][0].Close(websocket.StatusNormalClosure, "done")
		}(u)
	}
	unreg.Wait()

	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if h.ConnectionCount() == users*(tabs-1) {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	if got := h.ConnectionCount(); got != users*(tabs-1) {
		t.Fatalf("after unregister connection count = %d, want %d", got, users*(tabs-1))
	}

	for u := 0; u < users; u++ {
		for tab := 1; tab < tabs; tab++ {
			_ = clients[u][tab].Close(websocket.StatusNormalClosure, "done")
		}
	}
}

func waitForCount(t *testing.T, h *Hub, want int) {
	t.Helper()
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if h.ConnectionCount() == want {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func dial(t *testing.T, ctx context.Context, httpURL, user string) *websocket.Conn {
	t.Helper()
	wsURL := "ws" + strings.TrimPrefix(httpURL, "http") + "?user=" + user
	conn, _, err := websocket.Dial(ctx, wsURL, nil)
	if err != nil {
		t.Fatalf("dial %s: %v", user, err)
	}
	return conn
}

func readText(t *testing.T, ctx context.Context, conn *websocket.Conn) string {
	t.Helper()
	_, data, err := conn.Read(ctx)
	if err != nil {
		t.Fatalf("read: %v", err)
	}
	return string(data)
}

func userID(i int) string {
	return "user_" + string(rune('0'+i))
}
