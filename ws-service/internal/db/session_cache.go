package db

import (
	"sync"
	"time"
)

const defaultSessionCacheMax = 512

type cacheEntry struct {
	rec       cachedSession
	gen       uint64
	tombstone bool
}

type sessionCache struct {
	mu    sync.Mutex
	items map[string]cacheEntry
	max   int
}

func newSessionCache() *sessionCache {
	return &sessionCache{items: make(map[string]cacheEntry), max: defaultSessionCacheMax}
}

// get returns a living cached row. gen is the current generation even on miss
// so a later set can refuse to restore a row invalidated during the query.
func (c *sessionCache) get(hash string, now time.Time, ttl time.Duration) (cachedSession, uint64, bool) {
	if c == nil {
		return cachedSession{}, 0, false
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	c.sweepLocked(now, ttl)
	item, ok := c.items[hash]
	if !ok {
		return cachedSession{}, 0, false
	}
	if item.tombstone {
		return cachedSession{}, item.gen, false
	}
	if now.Sub(item.rec.cachedAt) >= ttl {
		delete(c.items, hash)
		return cachedSession{}, item.gen, false
	}
	return item.rec, item.gen, true
}

func (c *sessionCache) generation(hash string) uint64 {
	if c == nil {
		return 0
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	item, ok := c.items[hash]
	if !ok {
		return 0
	}
	return item.gen
}

func (c *sessionCache) set(hash string, item cachedSession, expectedGen uint64, now time.Time, ttl time.Duration) {
	if c == nil {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	c.sweepLocked(now, ttl)
	if existing, ok := c.items[hash]; ok && existing.gen != expectedGen {
		return
	}
	item.cachedAt = now
	c.items[hash] = cacheEntry{rec: item, gen: expectedGen, tombstone: false}
	c.evictLocked()
}

func (c *sessionCache) invalidate(hash string, now time.Time) {
	if c == nil {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	item := c.items[hash]
	item.gen++
	item.tombstone = true
	item.rec = cachedSession{cachedAt: now}
	c.items[hash] = item
}

func (c *sessionCache) sweepLocked(now time.Time, ttl time.Duration) {
	for hash, item := range c.items {
		stamp := item.rec.cachedAt
		if stamp.IsZero() || now.Sub(stamp) >= ttl {
			delete(c.items, hash)
		}
	}
}

func (c *sessionCache) evictLocked() {
	max := c.max
	if max <= 0 {
		max = defaultSessionCacheMax
	}
	for len(c.items) > max {
		var oldestHash string
		var oldest time.Time
		first := true
		for hash, item := range c.items {
			stamp := item.rec.cachedAt
			if first || stamp.Before(oldest) {
				oldestHash = hash
				oldest = stamp
				first = false
			}
		}
		delete(c.items, oldestHash)
	}
}

func (c *sessionCache) len() int {
	if c == nil {
		return 0
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	n := 0
	for _, item := range c.items {
		if !item.tombstone {
			n++
		}
	}
	return n
}
