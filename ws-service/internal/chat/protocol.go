package chat

import (
	"encoding/json"
	"errors"
	"regexp"
	"strings"
	"unicode/utf8"
)

const (
	MaxFrameBytes   = 16 * 1024
	MaxTextRunes    = 2000
	maxSenderRunes  = 64
	AnonymousSender = "anonymous"
)

var (
	channelPattern  = regexp.MustCompile(`^#[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$`)
	usernamePattern = regexp.MustCompile(`^[a-z][a-z0-9_-]{2,31}$`)
)

// FrameType is the client-to-gateway command discriminator.
type FrameType string

const (
	FrameJoin    FrameType = "join"
	FrameLeave   FrameType = "leave"
	FrameMessage FrameType = "message"
)

// Frame is the small client-to-gateway chat protocol. Payload is optional
// opaque JSON on every command and is not interpreted by the gateway.
type Frame struct {
	Type    FrameType       `json:"type"`
	Target  string          `json:"target"`
	Text    string          `json:"text,omitempty"`
	Payload json.RawMessage `json:"payload,omitempty"`
}

// Message is the browser-safe gateway-to-client chat message. Payload, when
// present, is copied from the client command without interpretation.
type Message struct {
	Type    string          `json:"type"`
	Target  string          `json:"target"`
	Sender  string          `json:"sender"`
	Text    string          `json:"text"`
	Payload json.RawMessage `json:"payload,omitempty"`
}

// SubscriptionsFrame is a caller-specific snapshot of channel memberships.
// It never contains a directory of channels or other users' subscriptions.
type SubscriptionsFrame struct {
	Type     string          `json:"type"`
	Channels []string        `json:"channels"`
	Payload  json.RawMessage `json:"payload,omitempty"`
}

// MembershipFrame acknowledges a join or leave for one channel.
type MembershipFrame struct {
	Type    string          `json:"type"`
	Target  string          `json:"target"`
	Payload json.RawMessage `json:"payload,omitempty"`
}

// ErrorFrame is a safe, non-sensitive protocol error. Target correlates
// channel-specific errors with the request that caused them.
type ErrorFrame struct {
	Type    string          `json:"type"`
	Error   string          `json:"error"`
	Target  string          `json:"target,omitempty"`
	Payload json.RawMessage `json:"payload,omitempty"`
}

// NormalizeTarget trims input and normalizes usernames without exposing IDs.
func NormalizeTarget(value string) string {
	target := strings.TrimSpace(value)
	if strings.HasPrefix(target, "#") {
		return target
	}
	return strings.ToLower(target)
}

// NormalizeUsername normalizes a chat display name.
func NormalizeUsername(value string) string {
	return strings.ToLower(strings.TrimSpace(value))
}

// IsChannel reports whether target uses the public #channel format.
func IsChannel(target string) bool {
	return channelPattern.MatchString(target)
}

// IsUsername reports whether target is a living-account-style username.
func IsUsername(target string) bool {
	return usernamePattern.MatchString(target) && target != AnonymousSender
}

// ValidTarget reports whether target can be used for chat routing.
func ValidTarget(target string) bool {
	return IsChannel(target) || IsUsername(target)
}

// ParseFrame validates one client frame without retaining its contents.
func ParseFrame(data []byte) (Frame, error) {
	if len(data) == 0 || len(data) > MaxFrameBytes {
		return Frame{}, errors.New("invalid frame size")
	}
	var frame Frame
	if err := json.Unmarshal(data, &frame); err != nil {
		return Frame{}, errors.New("invalid JSON")
	}
	frame.Target = NormalizeTarget(frame.Target)
	if !ValidTarget(frame.Target) {
		return Frame{}, errors.New("invalid target")
	}
	switch frame.Type {
	case FrameJoin, FrameLeave:
		if !IsChannel(frame.Target) {
			return Frame{}, errors.New("channel required")
		}
	case FrameMessage:
		frame.Text = strings.TrimSpace(frame.Text)
		if frame.Text == "" || utf8.RuneCountInString(frame.Text) > MaxTextRunes {
			return Frame{}, errors.New("invalid text")
		}
	default:
		return Frame{}, errors.New("invalid frame type")
	}
	return frame, nil
}

// NewMessage creates a browser-safe message using only the chat display name.
// The optional payload is copied without interpretation.
func NewMessage(frame Frame, sender string) Message {
	sender = NormalizeUsername(sender)
	if (!IsUsername(sender) && sender != AnonymousSender) || utf8.RuneCountInString(sender) > maxSenderRunes {
		sender = AnonymousSender
	}
	return Message{
		Type:    "message",
		Target:  frame.Target,
		Sender:  sender,
		Text:    frame.Text,
		Payload: frame.Payload,
	}
}

// NewSubscriptions creates a caller-specific membership snapshot. An empty
// snapshot is encoded as [] rather than null for straightforward clients.
func NewSubscriptions(channels []string) SubscriptionsFrame {
	if channels == nil {
		channels = []string{}
	}
	return SubscriptionsFrame{Type: "subscriptions", Channels: channels}
}

// NewMembership creates a join or leave acknowledgement. An optional payload
// is echoed from the corresponding client command.
func NewMembership(kind, target string, payload ...json.RawMessage) MembershipFrame {
	frame := MembershipFrame{Type: kind, Target: target}
	if len(payload) > 0 {
		frame.Payload = payload[0]
	}
	return frame
}

// NewError creates a safe protocol error frame.
func NewError(code string) ErrorFrame {
	return ErrorFrame{Type: "error", Error: code}
}

// NewTargetError creates a safe error correlated with one channel.
func NewTargetError(code, target string) ErrorFrame {
	return ErrorFrame{Type: "error", Error: code, Target: target}
}
