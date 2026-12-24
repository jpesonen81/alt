package main

import (
	"context"
	"errors"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/coder/websocket"
	sentryhttp "github.com/getsentry/sentry-go/http"

	"github.com/jpesonen81/alt/ws-service/internal/auth"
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
		log.Fatalf("sentry: %v", err)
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
	mux := http.NewServeMux()
	mux.HandleFunc("/healthz", func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("ok"))
	})
	mux.HandleFunc("/ws", wsHandler(cfg, verifier, h))

	sentryHandler := sentryhttp.New(sentryhttp.Options{
		Repanic: true,
	})

	srv := &http.Server{
		Addr:              ":" + cfg.Port,
		Handler:           sentryHandler.Handle(mux),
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
		observe.CaptureWarning(err)
	}
}

func fatal(stage string, err error) {
	observe.CaptureError(fmt.Errorf("%s: %w", stage, err))
	observe.Flush()
	log.Fatalf("%s: %v", stage, err)
}

func wsHandler(cfg *config.Config, verifier *auth.Verifier, h *hub.Hub) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		token := r.URL.Query().Get("token")
		if token == "" {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}

		userID, err := verifier.Verify(r.Context(), token)
		if err != nil {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}

		conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{
			OriginPatterns: cfg.AllowedOrigins,
		})
		if err != nil {
			log.Printf("websocket accept: %v", err)
			observe.CaptureWarning(err)
			observe.LogWarn(r.Context(), "websocket_accept_failed")
			return
		}

		h.Register(userID, conn)
		defer h.Unregister(userID, conn)
		defer conn.Close(websocket.StatusNormalClosure, "")

		connCtx, cancel := context.WithCancel(r.Context())
		defer cancel()

		go keepalive(connCtx, h, conn, cancel)

		for {
			if _, _, err := conn.Read(connCtx); err != nil {
				return
			}
		}
	}
}

func keepalive(ctx context.Context, h *hub.Hub, conn *websocket.Conn, cancel context.CancelFunc) {
	ticker := time.NewTicker(pingInterval)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			pingCtx, pingCancel := context.WithTimeout(ctx, pingTimeout)
			err := h.Ping(pingCtx, conn)
			pingCancel()
			if err != nil {
				observe.CaptureWarning(err)
				observe.LogWarn(ctx, "websocket_ping_failed")
				cancel()
				_ = conn.Close(websocket.StatusGoingAway, "ping failed")
				return
			}
		}
	}
}
