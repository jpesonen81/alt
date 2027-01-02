// @vitest-environment happy-dom
import { createSignal } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, describe, expect, it, vi } from "vitest";
import AuthorAction, { AuthorActionsProvider } from "../src/AuthorAction";
import type { AuthorActions } from "../src/AuthorAction";
import type { FriendListResponse } from "../src/lib/api";

let dispose: (() => void) | undefined;

afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.innerHTML = "";
});

async function waitFor(check: () => boolean): Promise<void> {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > 1000) throw new Error("Timed out waiting for author action.");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function click(button: HTMLButtonElement | null): void {
  if (!button) throw new Error("Expected button was not rendered.");
  button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
}

describe("author access controls", () => {
  it("states grant direction and lets each side change only their own grant", async () => {
    const [relationships, setRelationships] = createSignal<FriendListResponse>({
      outgoing: [],
      incoming: [{ username: "alice" }],
    });
    const grant = vi.fn(async (username: string) => {
      setRelationships((current) => ({
        ...current,
        outgoing: [...current.outgoing, { username }],
      }));
      return true;
    });
    const revoke = vi.fn(async (username: string) => {
      setRelationships((current) => ({
        ...current,
        outgoing: current.outgoing.filter((friend) => friend.username !== username),
      }));
      return true;
    });
    const actions: AuthorActions = {
      currentUsername: () => "bob",
      canManage: () => true,
      relationships,
      relationshipStatus: () => "ready",
      refresh: async () => true,
      grant,
      revoke,
    };
    const root = document.createElement("div");
    document.body.append(root);
    dispose = render(
      () => (
        <AuthorActionsProvider value={actions}>
          <AuthorAction username="alice" />
        </AuthorActionsProvider>
      ),
      root,
    );

    click(root.querySelector<HTMLButtonElement>(".author-action-trigger"));
    await waitFor(() => root.textContent?.includes("already grants you access") ?? false);
    expect(root.textContent).toContain("@alice already grants you access to their non-public posts.");
    click([...root.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.includes("Let @alice")));
    await waitFor(() => grant.mock.calls.length === 1);

    click(root.querySelector<HTMLButtonElement>(".author-action-trigger"));
    await waitFor(() => root.textContent?.includes("can read all your current and future non-public posts") ?? false);
    click([...root.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.includes("Revoke their access")));
    await waitFor(() => revoke.mock.calls.length === 1);
    expect(grant).toHaveBeenCalledWith("alice");
    expect(revoke).toHaveBeenCalledWith("alice");
  });

  it("does not make self or anonymous identities interactive", () => {
    const actions: AuthorActions = {
      currentUsername: () => "bob",
      canManage: () => true,
      relationships: () => ({ outgoing: [], incoming: [] }),
      relationshipStatus: () => "ready",
      refresh: async () => true,
      grant: async () => true,
      revoke: async () => true,
    };
    const root = document.createElement("div");
    document.body.append(root);
    dispose = render(
      () => (
        <AuthorActionsProvider value={actions}>
          <AuthorAction username="bob" />
          <AuthorAction username="anonymous" />
        </AuthorActionsProvider>
      ),
      root,
    );
    expect(root.querySelectorAll(".author-action-trigger")).toHaveLength(0);
    expect(root.textContent).toContain("by bob");
    expect(root.textContent).toContain("by anonymous");
  });

});
