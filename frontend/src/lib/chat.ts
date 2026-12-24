import { isValidUsername } from "./username";

export const MAX_CHAT_TEXT_LENGTH = 2_000;
const CHANNEL_PATTERN = /^#[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;

export type ChatMessage = {
  type: "message";
  target: string;
  sender: string;
  text: string;
  sentAt?: string;
};

export type ChatFrame = {
  type: "join" | "leave" | "message";
  target: string;
  text?: string;
};

export function normalizeChatTarget(value: string): string {
  const target = value.trim();
  return target.startsWith("#") ? target : target.toLowerCase();
}

export function isChatChannel(target: string): boolean {
  return CHANNEL_PATTERN.test(target);
}

export function isChatTarget(target: string): boolean {
  return isChatChannel(target) || isValidUsername(target);
}

export function chatMessageMatchesTarget(message: ChatMessage, target: string): boolean {
  const normalizedTarget = normalizeChatTarget(target);
  if (isChatChannel(message.target)) return message.target === normalizedTarget;
  // Direct messages retain the original destination in `target`. The
  // recipient sees the sender as the conversation peer, while the sender's
  // echo has the recipient as its target.
  return message.target === normalizedTarget || message.sender === normalizedTarget;
}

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
  const sender = record.sender.trim();
  const text = record.text;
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
    ...(typeof record.sentAt === "string" ? { sentAt: record.sentAt } : {}),
  };
}
