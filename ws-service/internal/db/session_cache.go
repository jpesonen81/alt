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
	present   bool
}

// cacheTicket belongs to one lookup. Removing or invalidating an entry changes
// its generation, so an older lookup cannot write the entry back later.
type cacheTicket struct {
	entry *cacheEntry
	gen   uint64
}

type sessionCache struct {
	mu      sync.Mutex
	items   map[string]*cacheEntry
	max     int
	nextGen uint64
}

func newSessionCache() *sessionCache {
	return &sessionCache{items: make(map[string]*cacheEntry), max: defaultSessionCacheMax}
}

func (c *sessionCache) nextGenerationLocked() uint64 {
	c.nextGen++
	return c.nextGen
}

func (c *sessionCache) newEntryLocked() *cacheEntry {
	return &cacheEntry{gen: c.nextGenerationLocked()}
}

func (c *sessionCache) removeLocked(hash string, entry *cacheEntry) {
	if c.items[hash] != entry {
		return
	}
	delete(c.items, hash)
	entry.gen = c.nextGenerationLocked()
	entry.rec = cachedSession{}
	entry.tombstone = false
	entry.present = false
}

func (c *sessionCache) ensureCapacityLocked() {
	max := c.max
	if max <= 0 {
		max = defaultSessionCacheMax
	}
	for len(c.items) >= max {
		c.evictOldestLocked()
	}
}

func (c *sessionCache) evictOldestLocked() {
	var oldestHash string
	var oldestEntry *cacheEntry
	var oldest time.Time
	first := true
	for hash, entry := range c.items {
		stamp := entry.rec.cachedAt
		if first || stamp.Before(oldest) {
			oldestHash = hash
			oldestEntry = entry
			oldest = stamp
			first = false
		}
	}
	if oldestEntry != nil {
		c.removeLocked(oldestHash, oldestEntry)
	}
}

// get returns a living cached row and a ticket for a possible refresh. A miss
// starts a new generation, including when another lookup is already in flight,
// so only the newest lookup can populate the entry.
func (c *sessionCache) get(hash string, now time.Time, ttl time.Duration) (cachedSession, *cacheTicket, bool) {
	if c == nil {
		return cachedSession{}, nil, false
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	c.sweepLocked(now, ttl)

	entry := c.items[hash]
	if entry == nil {
		c.ensureCapacityLocked()
		entry = c.newEntryLocked()
		c.items[hash] = entry
	} else if !entry.present || entry.tombstone {
		entry.gen = c.nextGenerationLocked()
		entry.rec = cachedSession{}
		entry.tombstone = false
		entry.present = false
	}
	ticket := &cacheTicket{entry: entry, gen: entry.gen}
	if !entry.present || entry.tombstone {
		return cachedSession{}, ticket, false
	}
	return entry.rec, ticket, true
}

// generation returns the current ticket for a hash, or nil when it was evicted.
func (c *sessionCache) generation(hash string) *cacheTicket {
	if c == nil {
		return nil
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	entry := c.items[hash]
	if entry == nil {
		return nil
	}
	return &cacheTicket{entry: entry, gen: entry.gen}
}

func (c *sessionCache) set(hash string, item cachedSession, ticket *cacheTicket, now time.Time, ttl time.Duration) {
	if c == nil || ticket == nil || ticket.entry == nil {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	c.sweepLocked(now, ttl)
	if c.items[hash] != ticket.entry || ticket.entry.gen != ticket.gen {
		return
	}
	item.cachedAt = now
	ticket.entry.rec = item
	ticket.entry.tombstone = false
	ticket.entry.present = true
}

// abandon drops a pending lookup without caching a failure. It never removes
// a newer invalidation or a different lookup's generation.
func (c *sessionCache) abandon(hash string, ticket *cacheTicket) {
	if c == nil || ticket == nil || ticket.entry == nil {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.items[hash] != ticket.entry || ticket.entry.gen != ticket.gen {
		return
	}
	c.removeLocked(hash, ticket.entry)
}

func (c *sessionCache) invalidate(hash string, now time.Time) {
	if c == nil {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	entry := c.items[hash]
	if entry == nil {
		c.ensureCapacityLocked()
		entry = &cacheEntry{}
		c.items[hash] = entry
	}
	entry.gen = c.nextGenerationLocked()
	entry.rec = cachedSession{cachedAt: now}
	entry.tombstone = true
	entry.present = true
}

func (c *sessionCache) sweepLocked(now time.Time, ttl time.Duration) {
	for hash, entry := range c.items {
		if !entry.present {
			continue
		}
		stamp := entry.rec.cachedAt
		if stamp.IsZero() || now.Sub(stamp) >= ttl {
			c.removeLocked(hash, entry)
		}
	}
}

func (c *sessionCache) len() int {
	if c == nil {
		return 0
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	n := 0
	for _, entry := range c.items {
		if entry.present && !entry.tombstone {
			n++
		}
	}
	return n
}
