import { isValidUsername } from "./username";

// Maximum message length in Unicode code points, matching the gateway limit.
export const MAX_CHAT_TEXT_LENGTH = 2_000;
// Channel grammar: #, an alphanumeric character, then up to 63 letters, digits, _ or -.
const CHANNEL_PATTERN = /^#[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;

/** Any value that can be represented as JSON. */
export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };

/**
 * A chat message delivered by the gateway to a browser.
 * `target` is a channel or direct-message recipient; `sender` is a display name or "anonymous".
 * `payload` is optional, untrusted opaque JSON. The current UI ignores it.
 */
export type ChatMessage = {
  type: "message";
  target: string;
  sender: string;
  text: string;
  payload?: JsonValue;
};

/**
 * A command sent by the browser to the gateway.
 * `join` and `leave` change one channel membership and carry no text;
 * every command may include optional opaque JSON payload, which the UI ignores.
 */
export type ChatFrame =
  | { type: "join" | "leave"; target: string; text?: never; payload?: JsonValue }
  | { type: "message"; target: string; text: string; payload?: JsonValue };

/**
 * Control frames delivered by the gateway to a chat client.
 * `subscriptions` contains only the caller's own channels, `joined` and `left`
 * acknowledge membership changes, and `error` may identify a target channel.
 * Every control frame may include optional opaque JSON payload, which the UI ignores.
 */
export type ChatControlFrame =
  | { type: "subscriptions"; channels: string[]; payload?: JsonValue }
  | { type: "joined"; target: string; payload?: JsonValue }
  | { type: "left"; target: string; payload?: JsonValue }
  | { type: "error"; error: string; target?: string; payload?: JsonValue };

/** Any message or control frame that a chat client can receive. */
export type ChatServerFrame = ChatMessage | ChatControlFrame;

/** Trim a target, preserving channel case and lowercasing usernames. */
export function normalizeChatTarget(value: string): string {
  const target = value.trim();
  return target.startsWith("#") ? target : target.toLowerCase();
}

/** Return whether a target uses the gateway's #channel grammar. */
export function isChatChannel(target: string): boolean {
  return CHANNEL_PATTERN.test(target);
}

/** Return whether a target can route a message: a channel or a valid username. */
export function isChatTarget(target: string): boolean {
  return isChatChannel(target) || isValidUsername(target);
}

/**
 * Return whether a value contains only JSON-compatible data.
 * The iterative walk also handles deeply nested input without recursive calls.
 */
function isJsonValue(value: unknown): value is JsonValue {
  const pending: unknown[] = [value];
  const seen = new Set<object>();

  while (pending.length > 0) {
    const current = pending.pop();
    if (current === null || typeof current === "string" || typeof current === "boolean") continue;
    if (typeof current === "number") {
      if (!Number.isFinite(current)) return false;
      continue;
    }
    if (typeof current !== "object") return false;
    if (seen.has(current)) return false;
    seen.add(current);

    if (Array.isArray(current)) {
      for (const item of current) pending.push(item);
      continue;
    }
    const prototype = Object.getPrototypeOf(current);
    if (prototype !== Object.prototype && prototype !== null) return false;
    for (const item of Object.values(current)) pending.push(item);
  }
  return true;
}

/**
 * Extract and validate the optional payload shared by every chat frame.
 * Validation covers JSON shape only, never payload semantics or trust.
 */
function parsePayloadField(record: Record<string, unknown>): { payload?: JsonValue } | null {
  const payload = record.payload;
  if (payload === undefined) return {};
  if (!isJsonValue(payload)) return null;
  return { payload };
}

/** Return whether a message belongs to the selected channel or direct-message peer. */
export function chatMessageMatchesTarget(message: ChatMessage, target: string): boolean {
  const normalizedTarget = normalizeChatTarget(target);
  if (isChatChannel(message.target)) return message.target === normalizedTarget;
  // Direct messages retain the original destination in `target`. The
  // recipient sees the sender as the conversation peer, while the sender's
  // echo has the recipient as its target.
  return message.target === normalizedTarget || message.sender === normalizedTarget;
}

/**
 * Return the transcript-map key for a message.
 * Channels use their name; when the local identity is known, direct messages
 * use the other participant so sent and received messages share a conversation.
 */
export function chatConversationKey(message: ChatMessage, localUsername: string | null): string {
  if (isChatChannel(message.target)) return message.target;
  const local = localUsername ? normalizeChatTarget(localUsername) : null;
  if (local && message.sender === local) return message.target;
  if (local && message.target === local) return message.sender;
  return message.sender;
}

/**
 * Validate and normalize an untrusted gateway control frame.
 * Returns null for malformed frames or targets; subscription channels are deduplicated.
 * Payload semantics are not validated.
 */
export function parseChatControlFrame(value: unknown): ChatControlFrame | null {
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  const payload = parsePayloadField(record);
  if (!payload) return null;

  if (record.type === "subscriptions") {
    if (!Array.isArray(record.channels)) return null;
    const channels = record.channels.map((channel) =>
      typeof channel === "string" ? normalizeChatTarget(channel) : "",
    );
    if (channels.some((channel) => !isChatChannel(channel))) return null;
    return { type: "subscriptions", channels: [...new Set(channels)], ...payload };
  }

  if (record.type === "joined" || record.type === "left") {
    if (typeof record.target !== "string") return null;
    const target = normalizeChatTarget(record.target);
    if (!isChatChannel(target)) return null;
    return { type: record.type, target, ...payload };
  }

  if (record.type === "error") {
    if (typeof record.error !== "string" || record.error.length === 0) return null;
    let target: string | undefined;
    if (record.target !== undefined) {
      if (typeof record.target !== "string") return null;
      target = normalizeChatTarget(record.target);
      if (!isChatChannel(target)) return null;
    }
    return { type: "error", error: record.error, ...(target ? { target } : {}), ...payload };
  }

  return null;
}

/**
 * Validate and normalize an untrusted gateway message.
 * Returns null for invalid targets, senders, payloads, blank text, or text over the limit.
 * Payload semantics are not validated.
 */
export function parseChatMessage(value: unknown): ChatMessage | null {
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  if (
    record.type !== "message" ||
    typeof record.target !== "string" ||
    typeof record.sender !== "string" ||
    typeof record.text !== "string"
  ) {
    return null;
  }

  const target = normalizeChatTarget(record.target);
  const sender = normalizeChatTarget(record.sender);
  const text = record.text;
  const payload = parsePayloadField(record);
  if (!payload) return null;
  if (
    !isChatTarget(target) ||
    (!isValidUsername(sender) && sender !== "anonymous") ||
    text.trim().length === 0 ||
    Array.from(text).length > MAX_CHAT_TEXT_LENGTH
  ) {
    return null;
  }

  return {
    type: "message",
    target,
    sender,
    text,
    ...payload,
  };
}
