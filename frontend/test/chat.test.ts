import { describe, expect, it } from "vitest";
import {
  MAX_CHAT_TEXT_LENGTH,
  chatConversationKey,
  chatMessageMatchesTarget,
  isChatTarget,
  normalizeChatTarget,
  parseChatControlFrame,
  parseChatMessage,
} from "../src/lib/chat";

describe("chat protocol", () => {
  it("normalizes usernames and preserves channel targets", () => {
    expect(normalizeChatTarget(" Alice ")).toBe("alice");
    expect(normalizeChatTarget(" #SomeChan ")).toBe("#SomeChan");
    expect(isChatTarget("alice")).toBe(true);
    expect(isChatTarget("#some-chan")).toBe(true);
    expect(isChatTarget("not a target")).toBe(false);
    expect(isChatTarget("anonymous")).toBe(false);
    expect(isChatTarget("#")).toBe(false);
  });

  it("matches direct messages from either side of the conversation", () => {
    const incoming = {
      type: "message" as const,
      target: "bob",
      sender: "alice",
      text: "hello",
    };
    expect(chatMessageMatchesTarget(incoming, "alice")).toBe(true);
    expect(chatMessageMatchesTarget(incoming, "bob")).toBe(true);
    expect(chatMessageMatchesTarget(incoming, "charlie")).toBe(false);
    expect(chatMessageMatchesTarget({ ...incoming, target: "#chan" }, "#chan")).toBe(true);
    expect(chatMessageMatchesTarget({ ...incoming, target: "#chan" }, "alice")).toBe(false);
  });

  it("parses caller-specific subscription and membership frames", () => {
    expect(parseChatControlFrame({ type: "subscriptions", channels: ["#one", "#one"] })).toEqual({
      type: "subscriptions",
      channels: ["#one"],
    });
    expect(parseChatControlFrame({ type: "subscriptions", channels: ["alice"] })).toBeNull();
    expect(parseChatControlFrame({ type: "joined", target: "#one" })).toEqual({ type: "joined", target: "#one" });
    expect(parseChatControlFrame({ type: "left", target: "#one" })).toEqual({ type: "left", target: "#one" });
    expect(parseChatControlFrame({ type: "error", error: "channel_limit", target: "#one" })).toEqual({
      type: "error",
      error: "channel_limit",
      target: "#one",
    });
    expect(parseChatControlFrame({ type: "error", error: "channel_limit", target: "alice" })).toBeNull();
  });

  it("preserves and validates payload on every control frame", () => {
    expect(parseChatControlFrame({
      type: "subscriptions",
      channels: ["#one"],
      payload: { source: "snapshot" },
    })).toEqual({
      type: "subscriptions",
      channels: ["#one"],
      payload: { source: "snapshot" },
    });
    expect(parseChatControlFrame({ type: "joined", target: "#one", payload: null })).toEqual({
      type: "joined",
      target: "#one",
      payload: null,
    });
    expect(parseChatControlFrame({ type: "left", target: "#one", payload: ["leave"] })).toEqual({
      type: "left",
      target: "#one",
      payload: ["leave"],
    });
    expect(parseChatControlFrame({
      type: "error",
      error: "channel_limit",
      target: "#one",
      payload: { reason: "full" },
    })).toEqual({
      type: "error",
      error: "channel_limit",
      target: "#one",
      payload: { reason: "full" },
    });
    expect(parseChatControlFrame({ type: "joined", target: "#one", payload: () => undefined })).toBeNull();
  });

  it("keys direct messages by the conversation peer and ignores payload", () => {
    const incoming = parseChatMessage({ type: "message", target: "bob", sender: "alice", text: "hi" });
    const echo = parseChatMessage({ type: "message", target: "bob", sender: "alice", text: "hi" });
    expect(chatConversationKey(incoming!, "bob")).toBe("alice");
    expect(chatConversationKey(echo!, "alice")).toBe("bob");
    const withPayload = parseChatMessage({
      type: "message",
      target: "bob",
      sender: "alice",
      text: "hi",
      payload: { role: "admin" },
    });
    expect(chatConversationKey(withPayload!, "alice")).toBe("bob");
    expect(chatConversationKey(parseChatMessage({ type: "message", target: "#chan", sender: "alice", text: "hi" })!, "bob")).toBe("#chan");
  });

  it("parses browser-safe messages and rejects malformed payloads", () => {
    expect(parseChatMessage({
      type: "message",
      target: "#chan",
      sender: "alice",
      text: "hello",
    })).toEqual({ type: "message", target: "#chan", sender: "alice", text: "hello" });
    expect(parseChatMessage({
      type: "message",
      target: "#chan",
      sender: "anonymous",
      text: "hello",
    })).toEqual({ type: "message", target: "#chan", sender: "anonymous", text: "hello" });
    expect(parseChatMessage({ type: "message", target: "#chan", sender: "alice", text: "" })).toBeNull();
    expect(parseChatMessage({ type: "other", target: "#chan", sender: "alice", text: "hello" })).toBeNull();
    expect(parseChatMessage({ type: "message", target: "#chan", sender: "principal:internal", text: "hello" })).toBeNull();
    expect(parseChatMessage({
      type: "message",
      target: "#chan",
      sender: "alice",
      text: "x".repeat(MAX_CHAT_TEXT_LENGTH + 1),
    })).toBeNull();
  });

  it("preserves optional freeform JSON payloads", () => {
    const message = { type: "message" as const, target: "#chan", sender: "alice", text: "hello" };
    const payload = { kind: "reaction", value: 2, nested: [true, null, { label: "x" }] };
    expect(parseChatMessage({ ...message, payload })).toEqual({ ...message, payload });
    expect(parseChatMessage({ ...message, payload: null })).toEqual({ ...message, payload: null });
    expect(parseChatMessage({ ...message, payload: [1, "two", false] })).toEqual({
      ...message,
      payload: [1, "two", false],
    });
    expect(parseChatMessage({ ...message, payload: Number.NaN })).toBeNull();
    expect(parseChatMessage({ ...message, payload: () => undefined })).toBeNull();

    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(parseChatMessage({ ...message, payload: cyclic })).toBeNull();
  });
});
