package hub

import (
	"sort"

	"github.com/coder/websocket"

	"github.com/jpesonen81/alt/ws-service/internal/chat"
)

// MaxChannelsPerConn caps distinct channel memberships for one socket so a
// single client cannot grow the in-memory registry without bound.
const MaxChannelsPerConn = 16

// chatRegistry contains only process-local routing state. It is never exposed
// as a channel directory or user directory.
type chatRegistry struct {
	connUsers     map[*websocket.Conn]string
	connChatUsers map[*websocket.Conn]string
	connChannels  map[*websocket.Conn]map[string]struct{}
	chatClients   map[string]map[*websocket.Conn]struct{}
	channels      map[string]map[string]map[*websocket.Conn]struct{}
}

func newChatRegistry() *chatRegistry {
	return &chatRegistry{
		connUsers:     make(map[*websocket.Conn]string),
		connChatUsers: make(map[*websocket.Conn]string),
		connChannels:  make(map[*websocket.Conn]map[string]struct{}),
		chatClients:   make(map[string]map[*websocket.Conn]struct{}),
		channels:      make(map[string]map[string]map[*websocket.Conn]struct{}),
	}
}

func (r *chatRegistry) registerUser(userID string, conn *websocket.Conn) {
	if r == nil {
		return
	}
	r.connUsers[conn] = userID
}

func (r *chatRegistry) registerChat(username string, conn *websocket.Conn) {
	if r == nil || !chat.IsUsername(username) {
		return
	}
	if previous, ok := r.connChatUsers[conn]; ok && previous != username {
		r.removeChatConn(previous, conn)
	}
	r.connChatUsers[conn] = username
	conns := r.chatClients[username]
	if conns == nil {
		conns = make(map[*websocket.Conn]struct{})
		r.chatClients[username] = conns
	}
	conns[conn] = struct{}{}
}

func (r *chatRegistry) unregister(conn *websocket.Conn) {
	if r == nil {
		return
	}
	if userID, ok := r.connUsers[conn]; ok {
		r.removeChannelUser(userID, conn)
		delete(r.connUsers, conn)
	}
	if username, ok := r.connChatUsers[conn]; ok {
		r.removeChatConn(username, conn)
		delete(r.connChatUsers, conn)
	}
}

func (r *chatRegistry) joinChannel(userID, channel string, conn *websocket.Conn) bool {
	if r == nil || r.connUsers[conn] != userID {
		return false
	}
	members := r.connChannels[conn]
	if members == nil {
		members = make(map[string]struct{})
		r.connChannels[conn] = members
	}
	if _, joined := members[channel]; !joined {
		if len(members) >= MaxChannelsPerConn {
			return false
		}
		members[channel] = struct{}{}
	}
	users := r.channels[channel]
	if users == nil {
		users = make(map[string]map[*websocket.Conn]struct{})
		r.channels[channel] = users
	}
	conns := users[userID]
	if conns == nil {
		conns = make(map[*websocket.Conn]struct{})
		users[userID] = conns
	}
	conns[conn] = struct{}{}
	return true
}

func (r *chatRegistry) leaveChannel(userID, channel string, conn *websocket.Conn) {
	if r == nil {
		return
	}
	members := r.connChannels[conn]
	delete(members, channel)
	if len(members) == 0 {
		delete(r.connChannels, conn)
	}
	users := r.channels[channel]
	conns := users[userID]
	delete(conns, conn)
	if len(conns) == 0 {
		delete(users, userID)
	}
	if len(users) == 0 {
		delete(r.channels, channel)
	}
}

func (r *chatRegistry) removeChannelUser(userID string, conn *websocket.Conn) {
	for channel := range r.connChannels[conn] {
		users := r.channels[channel]
		conns := users[userID]
		delete(conns, conn)
		if len(conns) == 0 {
			delete(users, userID)
		}
		if len(users) == 0 {
			delete(r.channels, channel)
		}
	}
	delete(r.connChannels, conn)
}

func (r *chatRegistry) removeChatConn(username string, conn *websocket.Conn) {
	conns := r.chatClients[username]
	delete(conns, conn)
	if len(conns) == 0 {
		delete(r.chatClients, username)
	}
}

func (r *chatRegistry) snapshotChatUsers(username string) []*websocket.Conn {
	return snapshotConns(r.chatClients[username])
}

func (r *chatRegistry) snapshotChannel(channel string) []*websocket.Conn {
	var conns []*websocket.Conn
	for _, userConns := range r.channels[channel] {
		conns = append(conns, snapshotConns(userConns)...)
	}
	return conns
}

func (r *chatRegistry) subscriptions(conn *websocket.Conn) []string {
	members := r.connChannels[conn]
	channels := make([]string, 0, len(members))
	for channel := range members {
		channels = append(channels, channel)
	}
	sort.Strings(channels)
	return channels
}

func (r *chatRegistry) isJoined(userID, channel string, conn *websocket.Conn) bool {
	if r == nil || r.connUsers[conn] != userID {
		return false
	}
	if _, ok := r.connChannels[conn][channel]; !ok {
		return false
	}
	_, ok := r.channels[channel][userID][conn]
	return ok
}

func (r *chatRegistry) reset() {
	if r == nil {
		return
	}
	r.connUsers = make(map[*websocket.Conn]string)
	r.connChatUsers = make(map[*websocket.Conn]string)
	r.connChannels = make(map[*websocket.Conn]map[string]struct{})
	r.chatClients = make(map[string]map[*websocket.Conn]struct{})
	r.channels = make(map[string]map[string]map[*websocket.Conn]struct{})
}

func snapshotConns(conns map[*websocket.Conn]struct{}) []*websocket.Conn {
	if len(conns) == 0 {
		return nil
	}
	out := make([]*websocket.Conn, 0, len(conns))
	for conn := range conns {
		out = append(out, conn)
	}
	return out
}

// RegisterChat makes a validated display username available for direct messages.
func (h *Hub) RegisterChat(username string, conn *websocket.Conn) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.chat.registerChat(username, conn)
}

// JoinChannel subscribes a registered user connection to a public channel.
// It returns false when the socket is unknown or already at MaxChannelsPerConn.
func (h *Hub) JoinChannel(userID, channel string, conn *websocket.Conn) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.chat.joinChannel(userID, channel, conn)
}

// LeaveChannel removes one channel subscription without closing the socket.
func (h *Hub) LeaveChannel(userID, channel string, conn *websocket.Conn) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.chat.leaveChannel(userID, channel, conn)
}

// Subscriptions returns only the channels joined by this connection, sorted
// for deterministic snapshots. It is not a channel directory.
func (h *Hub) Subscriptions(conn *websocket.Conn) []string {
	h.mu.RLock()
	defer h.mu.RUnlock()
	return h.chat.subscriptions(conn)
}

// IsJoined reports whether this exact connection is subscribed to channel.
func (h *Hub) IsJoined(userID, channel string, conn *websocket.Conn) bool {
	h.mu.RLock()
	defer h.mu.RUnlock()
	return h.chat.isJoined(userID, channel, conn)
}

// SendToUsername writes to every socket registered for a chat username.
func (h *Hub) SendToUsername(username string, payload []byte) {
	h.mu.RLock()
	conns := h.chat.snapshotChatUsers(username)
	h.mu.RUnlock()
	h.writeAll(conns, payload)
}

// SendToChannel writes to every socket subscribed to a channel.
func (h *Hub) SendToChannel(channel string, payload []byte) {
	h.mu.RLock()
	conns := h.chat.snapshotChannel(channel)
	h.mu.RUnlock()
	h.writeAll(conns, payload)
}

// ChannelConnectionCount is intended for tests, not client-facing discovery.
func (h *Hub) ChannelConnectionCount(channel string) int {
	h.mu.RLock()
	defer h.mu.RUnlock()
	return len(h.chat.snapshotChannel(channel))
}

// ChatUserConnectionCount is intended for tests, not client-facing discovery.
func (h *Hub) ChatUserConnectionCount(username string) int {
	h.mu.RLock()
	defer h.mu.RUnlock()
	return len(h.chat.snapshotChatUsers(username))
}
