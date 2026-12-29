// 39-02 (M39-05): host-authoritative favorite round trip. The real panel
// writes an injected store under the registry-resolved agent name, echoes the
// set, and carries it on the reload-safe show-chat view. Rejected intents
// write and push nothing.

import assert from "node:assert/strict";
import type { NewSessionResponse } from "@agentclientprotocol/sdk/unstable";
import type { ModelFavoritesStore } from "../src/chat/modelFavorites.js";
import { activateChat, loadHostPanel, startChatted, type HostHarness, waitForValue } from "./support/panelHostHarness.js";

const MODEL_OPTION = {
  id: "model", name: "Model", category: "model", type: "select" as const, currentValue: "x",
  options: [{ value: "m3", name: "M3" }, { value: "x", name: "Small" }],
};

const withOptions = (): NewSessionResponse =>
  ({ sessionId: "s1", configOptions: [MODEL_OPTION] }) as NewSessionResponse;

type SetCall = { agentName: string; configId: string; value: string; favorite: boolean };

function recordingStore(): {
  store: ModelFavoritesStore;
  writes: SetCall[];
  data: Map<string, Record<string, string[]>>;
} {
  const writes: SetCall[] = [];
  const data = new Map<string, Record<string, string[]>>();
  const store: ModelFavoritesStore = {
    get(agentName, configId) {
      return data.get(agentName)?.[configId] ?? [];
    },
    forAgent(agentName) {
      return { ...(data.get(agentName) ?? {}) };
    },
    set(agentName, configId, value, favorite) {
      writes.push({ agentName, configId, value, favorite });
      const configs = { ...(data.get(agentName) ?? {}) };
      const values = configs[configId] ?? [];
      if (favorite) {
        if (!values.includes(value)) configs[configId] = [...values, value];
      } else {
        const next = values.filter((v) => v !== value);
        if (next.length === 0) delete configs[configId];
        else configs[configId] = next;
      }
      if (Object.keys(configs).length === 0) data.delete(agentName);
      else data.set(agentName, configs);
      return Promise.resolve({ ok: true } as const);
    },
    flush() {
      return Promise.resolve();
    },
  };
  return { store, writes, data };
}

function showChatViews(h: HostHarness): Record<string, unknown>[] {
  return h.posts.filter((p) => p.t === "view" && p.view === "show-chat");
}

function favoritePosts(h: HostHarness): Record<string, unknown>[] {
  return h.posts.filter((p) => p.t === "model-favorites");
}

describe("panel model favorites (39-02)", () => {
  it("an accepted favorite writes the registry-resolved agent and echoes the set", async () => {
    const { store, writes } = recordingStore();
    const h = loadHostPanel(() => ({ newSession: () => withOptions() }), undefined, { modelFavorites: store });
    const chatId = await startChatted(h);

    await h.receive({ command: "chat/option-favorite", chatId, configId: "model", value: "m3", favorite: true });

    assert.deepEqual(writes, [{ agentName: "demo-agent", configId: "model", value: "m3", favorite: true }]);
    const echo = favoritePosts(h).at(-1);
    assert.ok(echo, "a model-favorites echo was posted");
    assert.equal(echo!.chatId, chatId);
    assert.deepEqual(echo!.favorites, { model: ["m3"] });
  });

  it("re-activating the chat replays the same set on the show-chat view", async () => {
    const { store } = recordingStore();
    const h = loadHostPanel(() => ({ newSession: () => withOptions() }), undefined, { modelFavorites: store });
    const chatId = await startChatted(h);

    await h.receive({ command: "chat/option-favorite", chatId, configId: "model", value: "m3", favorite: true });
    // The first view predates the write — prove the reload path, not the echo.
    assert.deepEqual(showChatViews(h).at(-1)?.modelFavorites, {});
    await activateChat(h, chatId);
    assert.deepEqual(showChatViews(h).at(-1)?.modelFavorites, { model: ["m3"] });
  });

  it("removing a favorite clears the set on the next view and echo", async () => {
    const { store, writes } = recordingStore();
    const h = loadHostPanel(() => ({ newSession: () => withOptions() }), undefined, { modelFavorites: store });
    const chatId = await startChatted(h);

    await h.receive({ command: "chat/option-favorite", chatId, configId: "model", value: "m3", favorite: true });
    await h.receive({ command: "chat/option-favorite", chatId, configId: "model", value: "m3", favorite: false });

    assert.deepEqual(writes.at(-1), { agentName: "demo-agent", configId: "model", value: "m3", favorite: false });
    assert.deepEqual(favoritePosts(h).at(-1)?.favorites, {});
    await activateChat(h, chatId);
    assert.deepEqual(showChatViews(h).at(-1)?.modelFavorites, {});
  });

  it("a foreign chat id or an unadvertised value writes and pushes nothing", async () => {
    const { store, writes } = recordingStore();
    const h = loadHostPanel(() => ({ newSession: () => withOptions() }), undefined, { modelFavorites: store });
    const chatId = await startChatted(h);
    const before = favoritePosts(h).length;

    await h.receive({ command: "chat/option-favorite", chatId: "other", configId: "model", value: "m3", favorite: true });
    await h.receive({ command: "chat/option-favorite", chatId, configId: "model", value: "zzz", favorite: true });
    await h.receive({ command: "chat/option-favorite", chatId, configId: "model", value: "m3", favorite: "yes" });

    assert.deepEqual(writes, [], "a rejected intent never reaches the store");
    assert.equal(favoritePosts(h).length, before, "a rejected intent posts no echo");
  });

  it("a failed store write raises the favorite failure and posts no echo", async () => {
    const { store } = recordingStore();
    const failing: ModelFavoritesStore = {
      ...store,
      set: () => Promise.resolve({ ok: false, reason: "write-failed", diagnostic: "disk full" }),
    };
    const h = loadHostPanel(() => ({ newSession: () => withOptions() }), undefined, { modelFavorites: failing });
    try {
      const chatId = await startChatted(h);
      const before = favoritePosts(h).length;

      await h.receive({ command: "chat/option-favorite", chatId, configId: "model", value: "m3", favorite: true });
      await waitForValue(() => h.panel.messages.get(`favorite-not-saved:${chatId}`));

      const failure = h.panel.messages.get(`favorite-not-saved:${chatId}`);
      assert.equal(failure?.code, "favorite.not-saved");
      assert.equal(failure?.text, "Favorite not saved: write-failed");
      assert.deepEqual(failure?.scope, { kind: "field", chatId, field: "option:model" });
      assert.equal(favoritePosts(h).length, before, "no echo for a failed write");
    } finally {
      await Promise.all(h.registry.all().map((entry) => entry.chat.dispose()));
      h.dispose();
    }
  });
});
