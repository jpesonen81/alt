package hub

import (
	"context"
	"sync"
	"time"

	"github.com/coder/websocket"

	"github.com/jpesonen81/alt/ws-service/internal/observe"
)

const writeTimeout = 5 * time.Second

// Hub is a thread-safe registry of WebSocket connections keyed by Clerk user ID
// or disposable principal ID. A user may have multiple connections (for example,
// several browser tabs).
type Hub struct {
	mu      sync.RWMutex
	clients map[string]map[*websocket.Conn]struct{}
	chat    *chatRegistry
	writeMu sync.Map // *websocket.Conn -> *sync.Mutex
}

// New returns an empty Hub.
func New() *Hub {
	return &Hub{
		clients: make(map[string]map[*websocket.Conn]struct{}),
		chat:    newChatRegistry(),
	}
}

// Register adds conn to the set of connections for userID.
func (h *Hub) Register(userID string, conn *websocket.Conn) {
	h.mu.Lock()
	defer h.mu.Unlock()

	conns, ok := h.clients[userID]
	if !ok {
		conns = make(map[*websocket.Conn]struct{})
		h.clients[userID] = conns
	}
	conns[conn] = struct{}{}
	h.mutexFor(conn)
	h.chat.registerUser(userID, conn)
}

// Unregister removes conn from userID, chat users, and channel memberships.
func (h *Hub) Unregister(userID string, conn *websocket.Conn) {
	h.mu.Lock()
	defer h.mu.Unlock()

	if conns, ok := h.clients[userID]; ok {
		delete(conns, conn)
		if len(conns) == 0 {
			delete(h.clients, userID)
		}
	}
	h.chat.unregister(conn)
	h.writeMu.Delete(conn)
}

// SendToUser writes payload to every connection registered for userID.
func (h *Hub) SendToUser(userID string, payload []byte) {
	h.mu.RLock()
	conns := h.snapshotLocked(h.clients[userID])
	h.mu.RUnlock()
	h.writeAll(conns, payload)
}

// Broadcast writes payload to every connected client.
func (h *Hub) Broadcast(payload []byte) {
	h.mu.RLock()
	var conns []*websocket.Conn
	for _, userConns := range h.clients {
		conns = append(conns, h.snapshotLocked(userConns)...)
	}
	h.mu.RUnlock()
	h.writeAll(conns, payload)
}

// Ping sends a WebSocket ping on conn using the same per-connection write lock
// as message delivery so keepalive cannot race with hub writes.
func (h *Hub) Ping(ctx context.Context, conn *websocket.Conn) error {
	mu := h.mutexFor(conn)
	mu.Lock()
	defer mu.Unlock()
	return conn.Ping(ctx)
}

// CloseAll closes every registered connection. Used during graceful shutdown.
func (h *Hub) CloseAll(reason string) {
	h.mu.Lock()
	var conns []*websocket.Conn
	for _, userConns := range h.clients {
		conns = append(conns, h.snapshotLocked(userConns)...)
	}
	h.clients = make(map[string]map[*websocket.Conn]struct{})
	h.chat.reset()
	h.mu.Unlock()

	for _, conn := range conns {
		h.writeMu.Delete(conn)
		_ = conn.Close(websocket.StatusGoingAway, reason)
	}
}

// ConnectionCount returns the number of registered sockets. Intended for tests.
func (h *Hub) ConnectionCount() int {
	h.mu.RLock()
	defer h.mu.RUnlock()
	n := 0
	for _, conns := range h.clients {
		n += len(conns)
	}
	return n
}

// UserConnectionCount returns how many sockets are registered for userID.
func (h *Hub) UserConnectionCount(userID string) int {
	h.mu.RLock()
	defer h.mu.RUnlock()
	return len(h.clients[userID])
}

func (h *Hub) snapshotLocked(conns map[*websocket.Conn]struct{}) []*websocket.Conn {
	if len(conns) == 0 {
		return nil
	}
	out := make([]*websocket.Conn, 0, len(conns))
	for conn := range conns {
		out = append(out, conn)
	}
	return out
}

// SendToConn writes payload only to conn so chat errors and DM echoes stay on
// the sending tab instead of every socket for that principal.
func (h *Hub) SendToConn(conn *websocket.Conn, payload []byte) {
	h.write(conn, payload)
}

func (h *Hub) writeAll(conns []*websocket.Conn, payload []byte) {
	if len(conns) == 0 {
		return
	}
	buf := append([]byte(nil), payload...)
	for _, conn := range conns {
		go h.write(conn, buf)
	}
}

func (h *Hub) write(conn *websocket.Conn, payload []byte) {
	mu := h.mutexFor(conn)
	mu.Lock()
	defer mu.Unlock()

	ctx, cancel := context.WithTimeout(context.Background(), writeTimeout)
	defer cancel()
	if err := conn.Write(ctx, websocket.MessageText, payload); err != nil {
		observe.LogWarn(ctx, "hub_write_failed")
	}
}

func (h *Hub) mutexFor(conn *websocket.Conn) *sync.Mutex {
	if existing, ok := h.writeMu.Load(conn); ok {
		return existing.(*sync.Mutex)
	}
	mu := &sync.Mutex{}
	actual, _ := h.writeMu.LoadOrStore(conn, mu)
	return actual.(*sync.Mutex)
}
