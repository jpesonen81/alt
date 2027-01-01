package observe

import (
	"context"
	"net/url"
	"strings"
	"time"

	"github.com/getsentry/sentry-go"
)

const filtered = "[Filtered]"

// Init starts Sentry when SENTRY_DSN is set. A blank DSN leaves the SDK disabled.
func Init(dsn, environment string) error {
	dsn = strings.TrimSpace(dsn)
	if dsn == "" {
		return nil
	}
	if environment == "" {
		environment = "development"
	}
	return sentry.Init(sentry.ClientOptions{
		Dsn:                   dsn,
		Environment:           environment,
		EnableTracing:         true,
		TracesSampleRate:      1.0,
		SendDefaultPII:        false,
		BeforeSend:            scrubEvent,
		BeforeSendTransaction: scrubEvent,
		BeforeSendLog:         scrubLog,
	})
}

// Flush waits for buffered events to leave the process.
func Flush() {
	sentry.Flush(2 * time.Second)
}

// CaptureError reports err to Sentry when the SDK is enabled.
func CaptureError(err error) {
	if err == nil {
		return
	}
	sentry.CaptureException(err)
}

// CaptureWarning reports a handled failure without treating it as a crash.
func CaptureWarning(ctx context.Context, err error) {
	if err == nil {
		return
	}
	hub := sentry.GetHubFromContext(ctx)
	if hub == nil {
		hub = sentry.CurrentHub()
	}
	hub.WithScope(func(scope *sentry.Scope) {
		scope.SetLevel(sentry.LevelWarning)
		hub.CaptureException(err)
	})
}

// LogInfo sends a structured Sentry log.
func LogInfo(ctx context.Context, message string) {
	emitLog(ctx, false, message, nil)
}

// LogWarn sends a structured Sentry warning log.
func LogWarn(ctx context.Context, message string) {
	emitLog(ctx, true, message, nil)
}

// LogWarnReason sends a structured Sentry warning with a reason attribute.
func LogWarnReason(ctx context.Context, message, reason string) {
	emitLog(ctx, true, message, map[string]string{"reason": reason})
}

func emitLog(ctx context.Context, warn bool, message string, attrs map[string]string) {
	logger := sentry.NewLogger(ctx)
	entry := logger.Info()
	if warn {
		entry = logger.Warn()
	}
	entry = entry.String("service", "ws")
	for key, value := range attrs {
		entry = entry.String(key, value)
	}
	entry.Emit(message)
}

// SetService tags the current scope as the gateway.
func SetService() {
	sentry.ConfigureScope(func(scope *sentry.Scope) {
		scope.SetTag("service", "ws")
	})
}

func scrubEvent(event *sentry.Event, _ *sentry.EventHint) *sentry.Event {
	if event == nil {
		return nil
	}
	if event.Request != nil {
		event.Request.QueryString = scrubQuery(event.Request.QueryString)
		event.Request.URL = scrubURL(event.Request.URL)
		if event.Request.Headers != nil {
			for _, key := range []string{"Authorization", "Cookie", "authorization", "cookie"} {
				if _, ok := event.Request.Headers[key]; ok {
					event.Request.Headers[key] = filtered
				}
			}
		}
		event.Request.Cookies = ""
	}
	event.Message = scrubLogBody(event.Message)
	for i := range event.Exception {
		event.Exception[i].Value = scrubLogBody(event.Exception[i].Value)
	}
	return event
}

func scrubLog(event *sentry.Log) *sentry.Log {
	if event == nil {
		return nil
	}
	event.Body = scrubLogBody(event.Body)
	return event
}

func scrubLogBody(raw string) string {
	if raw == "" {
		return raw
	}
	if strings.Contains(raw, "://") {
		return scrubURL(raw)
	}
	if !strings.Contains(raw, "=") {
		return raw
	}
	return scrubQuery(raw)
}

func scrubQuery(raw string) string {
	if raw == "" {
		return raw
	}
	values, err := url.ParseQuery(raw)
	for key := range values {
		if strings.EqualFold(key, "token") || strings.EqualFold(key, "authToken") || strings.EqualFold(key, "auth_token") {
			values.Set(key, filtered)
		}
	}
	if err != nil {
		return filtered
	}
	return values.Encode()
}

func scrubURL(raw string) string {
	parsed, err := url.Parse(raw)
	if err != nil {
		return filtered
	}
	parsed.RawQuery = scrubQuery(parsed.RawQuery)
	return parsed.Redacted()
}
