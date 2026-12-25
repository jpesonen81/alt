package hub

import (
	"context"
	"sync"
	"time"

	"github.com/coder/websocket"
)

const writeTimeout = 5 * time.Second

// Hub is a thread-safe registry of WebSocket connections keyed by Clerk user ID
// or disposable principal ID. A user may have multiple connections (for example,
// several browser tabs).
type Hub struct {
	mu      sync.RWMutex
	clients map[string]map[*websocket.Conn]struct{}
	chat    *chatRegistry
	writers sync.Map // *websocket.Conn -> *connWriter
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
	writer := newConnWriter(conn)
	h.writers.Store(conn, writer)
	writer.start()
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
	if existing, ok := h.writers.LoadAndDelete(conn); ok {
		existing.(*connWriter).stop()
	}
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

// Ping sends a WebSocket ping on conn through the same per-connection write
// queue as message delivery so keepalive cannot race with hub writes.
func (h *Hub) Ping(ctx context.Context, conn *websocket.Conn) error {
	return h.writerFor(conn).ping(ctx)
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
		if existing, ok := h.writers.LoadAndDelete(conn); ok {
			existing.(*connWriter).stop()
		}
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
	h.enqueue(conn, payload)
}

func (h *Hub) writeAll(conns []*websocket.Conn, payload []byte) {
	for _, conn := range conns {
		h.enqueue(conn, payload)
	}
}

func (h *Hub) enqueue(conn *websocket.Conn, payload []byte) {
	h.writerFor(conn).enqueue(payload)
}

func (h *Hub) writerFor(conn *websocket.Conn) *connWriter {
	if existing, ok := h.writers.Load(conn); ok {
		return existing.(*connWriter)
	}
	return nil
}
