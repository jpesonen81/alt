import { describe, expect, it } from "vitest";
import {
  MAX_CHAT_TEXT_LENGTH,
  chatMessageMatchesTarget,
  isChatTarget,
  normalizeChatTarget,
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
});
