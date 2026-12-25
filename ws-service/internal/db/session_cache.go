package db

import (
	"sync"
	"time"
)

type sessionCache struct {
	mu    sync.Mutex
	items map[string]cachedSession
}

func newSessionCache() *sessionCache {
	return &sessionCache{items: make(map[string]cachedSession)}
}

func (c *sessionCache) get(hash string, now time.Time, ttl time.Duration) (cachedSession, bool) {
	if c == nil {
		return cachedSession{}, false
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	item, ok := c.items[hash]
	if !ok {
		return cachedSession{}, false
	}
	if now.Sub(item.cachedAt) >= ttl {
		delete(c.items, hash)
		return cachedSession{}, false
	}
	return item, true
}

func (c *sessionCache) set(hash string, item cachedSession) {
	if c == nil {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	c.items[hash] = item
}

func (c *sessionCache) invalidate(hash string) {
	if c == nil {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	delete(c.items, hash)
}
