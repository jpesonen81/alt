package pubsub

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"strings"

	"github.com/redis/go-redis/v9"

	"github.com/jpesonen81/alt/ws-service/internal/hub"
	"github.com/jpesonen81/alt/ws-service/internal/observe"
)

const channelName = "realtime:events"

// Event is the JSON payload published on realtime:events.
type Event struct {
	TargetUserID string          `json:"target_user_id"`
	EventType    string          `json:"event_type"`
	Data         json.RawMessage `json:"data"`
}

// Subscriber listens on Upstash Redis Pub/Sub and fans messages into the hub.
type Subscriber struct {
	client *redis.Client
	hub    *hub.Hub
}

// NewSubscriber parses UPSTASH_REDIS_URL and requires TLS (rediss://).
func NewSubscriber(redisURL string, h *hub.Hub) (*Subscriber, error) {
	opts, err := redis.ParseURL(redisURL)
	if err != nil {
		return nil, errors.New("parse redis url")
	}
	if opts.TLSConfig == nil {
		return nil, fmt.Errorf("UPSTASH_REDIS_URL must enable TLS (rediss://)")
	}
	return &Subscriber{
		client: redis.NewClient(opts),
		hub:    h,
	}, nil
}

// Ping verifies Redis connectivity.
func (s *Subscriber) Ping(ctx context.Context) error {
	return s.client.Ping(ctx).Err()
}

// Run subscribes to realtime:events until ctx is cancelled.
func (s *Subscriber) Run(ctx context.Context) error {
	pubsub := s.client.Subscribe(ctx, channelName)
	defer func() {
		_ = pubsub.Close()
	}()

	if _, err := pubsub.Receive(ctx); err != nil {
		if ctx.Err() != nil {
			return nil
		}
		return fmt.Errorf("subscribe %s: %w", channelName, err)
	}

	ch := pubsub.Channel()
	for {
		select {
		case <-ctx.Done():
			return nil
		case msg, ok := <-ch:
			if !ok {
				if ctx.Err() != nil {
					return nil
				}
				return fmt.Errorf("redis pubsub channel closed")
			}
			s.route(msg.Payload)
		}
	}
}

// Close releases the Redis client.
func (s *Subscriber) Close() error {
	return s.client.Close()
}

func (s *Subscriber) route(payload string) {
	var event Event
	if err := json.Unmarshal([]byte(payload), &event); err != nil {
		log.Printf("pubsub: drop invalid JSON: %v", err)
		observe.CaptureWarning(context.Background(), err)
		observe.LogWarn(context.Background(), "pubsub_invalid_json")
		return
	}

	body := []byte(payload)
	if strings.TrimSpace(event.TargetUserID) == "" {
		s.hub.Broadcast(body)
		return
	}
	s.hub.SendToUser(event.TargetUserID, body)
}
