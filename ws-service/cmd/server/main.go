package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/coder/websocket"
	sentryhttp "github.com/getsentry/sentry-go/http"

	"github.com/jpesonen81/alt/ws-service/internal/auth"
	"github.com/jpesonen81/alt/ws-service/internal/chat"
	"github.com/jpesonen81/alt/ws-service/internal/config"
	"github.com/jpesonen81/alt/ws-service/internal/db"
	"github.com/jpesonen81/alt/ws-service/internal/hub"
	"github.com/jpesonen81/alt/ws-service/internal/observe"
	"github.com/jpesonen81/alt/ws-service/internal/pubsub"
)

const (
	pingInterval = 30 * time.Second
	pingTimeout  = 10 * time.Second
)

func main() {
	cfg, err := config.Load()
	if err != nil {
		log.Fatalf("config: %v", err)
	}

	environment := "development"
	if cfg.AppEnv == "testing" {
		environment = "testing"
	}
	if err := observe.Init(cfg.SentryDSN, environment); err != nil {
		log.Printf("sentry disabled: %v", err)
	}
	defer observe.Flush()
	observe.SetService()

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	startupCtx, cancelStartup := context.WithTimeout(ctx, 15*time.Second)
	defer cancelStartup()

	sqlDB, err := db.Open(startupCtx, cfg.TursoURL, cfg.TursoToken)
	if err != nil {
		fatal("turso", err)
	}
	defer sqlDB.Close()

	h := hub.New()
	sub, err := pubsub.NewSubscriber(cfg.RedisURL, h)
	if err != nil {
		fatal("redis", err)
	}
	defer sub.Close()

	if err := sub.Ping(startupCtx); err != nil {
		fatal("redis ping", err)
	}

	go func() {
		if err := sub.Run(ctx); err != nil && ctx.Err() == nil {
			log.Printf("pubsub subscriber stopped: %v", err)
			observe.CaptureError(err)
			observe.LogWarn(ctx, "pubsub_subscriber_stopped")
			observe.Flush()
			stop()
		}
	}()

	observe.LogInfo(ctx, "ws_gateway_started")

	verifier := auth.NewVerifier(cfg.ClerkSecretKey)
	sessions := db.NewStore(sqlDB)
	mux := http.NewServeMux()
	mux.HandleFunc("/healthz", func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("ok"))
	})
	sentryHandler := sentryhttp.New(sentryhttp.Options{
		Repanic: true,
	})
	mux.Handle("/ws", sentryHandler.Handle(wsHandler(cfg, verifier, sessions, h)))

	srv := &http.Server{
		Addr:              ":" + cfg.Port,
		Handler:           mux,
		ReadHeaderTimeout: 10 * time.Second,
	}

	errCh := make(chan error, 1)
	go func() {
		log.Printf("listening on :%s", cfg.Port)
		errCh <- srv.ListenAndServe()
	}()

	select {
	case <-ctx.Done():
		log.Printf("shutdown signal received")
	case err := <-errCh:
		if err != nil && !errors.Is(err, http.ErrServerClosed) {
			fatal("http server", err)
		}
	}

	shutdownCtx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()

	h.CloseAll("server shutting down")
	if err := srv.Shutdown(shutdownCtx); err != nil {
		log.Printf("http shutdown: %v", err)
		observe.CaptureWarning(shutdownCtx, err)
	}
}

func fatal(stage string, err error) {
	observe.CaptureError(fmt.Errorf("%s: %w", stage, err))
	observe.Flush()
	log.Fatalf("%s: %v", stage, err)
}

var (
	errUnauthorized = errors.New("unauthorized")
	errSessionStore = errors.New("session store unavailable")
)

func authenticateSocket(ctx context.Context, token string, verifier *auth.Verifier, guests auth.GuestLookup) (string, error) {
	token = strings.TrimSpace(token)
	if token == "" {
		return "", errUnauthorized
	}
	if auth.IsGuestToken(token) {
		if guests == nil {
			return "", errUnauthorized
		}
		userID, err := guests.Lookup(ctx, token)
		if err != nil {
			if errors.Is(err, db.ErrInvalidSession) {
				return "", errUnauthorized
			}
			return "", fmt.Errorf("%w: %w", errSessionStore, err)
		}
		if userID == "" {
			return "", errUnauthorized
		}
		return userID, nil
	}
	userID, err := verifier.Verify(ctx, token)
	if err != nil {
		return "", errUnauthorized
	}
	return userID, nil
}

func chatDisplayName(ctx context.Context, guests auth.GuestLookup, token, userID string) string {
	lookup, ok := guests.(auth.ChatUsernameLookup)
	if !ok {
		return ""
	}
	username, err := lookup.LookupChatUsername(ctx, token, userID)
	if err != nil {
		if !errors.Is(err, db.ErrInvalidSession) {
			observe.LogWarnReason(ctx, "ws_chat_identity_failed", "username_lookup_failed")
		}
		return ""
	}
	username = chat.NormalizeUsername(username)
	if !chat.IsUsername(username) {
		return ""
	}
	return username
}

func sendChatFrame(h *hub.Hub, conn *websocket.Conn, frame any) {
	payload, _ := json.Marshal(frame)
	h.SendToConn(conn, payload)
}

func sendChatError(h *hub.Hub, conn *websocket.Conn, code, target string, payload json.RawMessage) {
	frame := chat.NewError(code)
	if target != "" {
		frame = chat.NewTargetError(code, target)
	}
	frame.Payload = payload
	sendChatFrame(h, conn, frame)
}

func sendChatSubscriptions(h *hub.Hub, conn *websocket.Conn) {
	sendChatFrame(h, conn, chat.NewSubscriptions(h.Subscriptions(conn)))
}

func wsHandler(cfg *config.Config, verifier *auth.Verifier, guests auth.GuestLookup, h *hub.Hub) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		token := r.URL.Query().Get("token")
		if token == "" {
			observe.LogWarnReason(r.Context(), "ws_auth_rejected", "missing_token")
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}

		userID, err := authenticateSocket(r.Context(), token, verifier, guests)
		if err != nil {
			if errors.Is(err, errSessionStore) {
				observe.CaptureWarning(r.Context(), err)
				observe.LogWarnReason(r.Context(), "ws_auth_rejected", "session_lookup_failed")
				http.Error(w, "service unavailable", http.StatusServiceUnavailable)
				return
			}
			observe.LogWarnReason(r.Context(), "ws_auth_rejected", "invalid_token")
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}

		conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{
			OriginPatterns: cfg.AllowedOrigins,
		})
		if err != nil {
			log.Printf("websocket accept: %v", err)
			observe.CaptureWarning(r.Context(), err)
			observe.LogWarn(r.Context(), "websocket_accept_failed")
			return
		}

		conn.SetReadLimit(chat.MaxFrameBytes)
		h.Register(userID, conn)
		sender := chatDisplayName(r.Context(), guests, token, userID)
		if sender != "" {
			h.RegisterChat(sender, conn)
		}
		sendChatSubscriptions(h, conn)
		observe.LogInfo(r.Context(), "ws_connected")
		defer observe.LogInfo(r.Context(), "ws_disconnected")
		defer h.Unregister(userID, conn)
		defer conn.Close(websocket.StatusNormalClosure, "")

		connCtx, cancel := context.WithCancel(r.Context())
		defer cancel()

		go keepalive(connCtx, h, conn, cancel, token, verifier, guests)

		for {
			_, data, err := conn.Read(connCtx)
			if err != nil {
				return
			}
			frame, err := chat.ParseFrame(data)
			if err != nil {
				sendChatError(h, conn, "invalid_message", "", nil)
				continue
			}

			switch frame.Type {
			case "join":
				if !h.JoinChannel(userID, frame.Target, conn) {
					sendChatError(h, conn, "channel_limit", frame.Target, frame.Payload)
					continue
				}
				sendChatFrame(h, conn, chat.NewMembership("joined", frame.Target, frame.Payload))
			case "leave":
				h.LeaveChannel(userID, frame.Target, conn)
				sendChatFrame(h, conn, chat.NewMembership("left", frame.Target, frame.Payload))
			case "message":
				if chat.IsChannel(frame.Target) && !h.IsJoined(userID, frame.Target, conn) {
					sendChatError(h, conn, "not_joined", frame.Target, frame.Payload)
					continue
				}
				payload, _ := json.Marshal(chat.NewMessage(frame, sender))
				if chat.IsChannel(frame.Target) {
					h.SendToChannel(frame.Target, payload)
					continue
				}
				if frame.Target != sender {
					h.SendToUsername(frame.Target, payload)
				}
				h.SendToConn(conn, payload)
			}
		}
	}
}

// recheckSocketAuth re-validates a disposable token after upgrade. Clerk JWTs
// are left to expire and reconnect; Turso lookup failures are returned so the
// caller can keep the socket instead of dropping everyone during an outage.
func recheckSocketAuth(ctx context.Context, token string, verifier *auth.Verifier, guests auth.GuestLookup) error {
	if !auth.IsGuestToken(token) {
		return nil
	}
	if guests == nil {
		return errUnauthorized
	}
	token = strings.TrimSpace(token)
	var userID string
	var err error
	if cached, ok := guests.(auth.CachedGuestLookup); ok {
		userID, err = cached.LookupCached(ctx, token)
	} else {
		userID, err = guests.Lookup(ctx, token)
	}
	if err != nil {
		if errors.Is(err, db.ErrInvalidSession) {
			return errUnauthorized
		}
		return fmt.Errorf("%w: %w", errSessionStore, err)
	}
	if userID == "" {
		return errUnauthorized
	}
	return nil
}

func keepalive(ctx context.Context, h *hub.Hub, conn *websocket.Conn, cancel context.CancelFunc, token string, verifier *auth.Verifier, guests auth.GuestLookup) {
	ticker := time.NewTicker(pingInterval)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			if err := recheckSocketAuth(ctx, token, verifier, guests); err != nil {
				if errors.Is(err, errSessionStore) {
					observe.LogWarnReason(ctx, "ws_session_recheck_failed", "session_lookup_failed")
				} else {
					observe.LogWarnReason(ctx, "ws_auth_rejected", "session_invalid")
					if cache, ok := guests.(auth.TokenCache); ok {
						cache.InvalidateToken(token)
					}
					cancel()
					_ = conn.Close(websocket.StatusPolicyViolation, "unauthorized")
					return
				}
			}
			pingCtx, pingCancel := context.WithTimeout(ctx, pingTimeout)
			err := h.Ping(pingCtx, conn)
			pingCancel()
			if err != nil {
				observe.LogWarn(ctx, "websocket_ping_failed")
				cancel()
				_ = conn.Close(websocket.StatusGoingAway, "ping failed")
				return
			}
		}
	}
}
