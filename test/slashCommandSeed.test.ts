// Quick 261007-jom: fresh chats complete '/' from a per-agent cache of
// last-advertised commands, mirroring the HIST-07 options prefill. The first
// live available_commands_update replaces the seed; captured aggregate state
// always wins; a never-cached agent stays null ("not yet known" — distinct
// from a live []).

import assert from "node:assert/strict";
import { loadHostPanel, startChat, startChatted, type HostHarness } from "./support/panelHostHarness.js";
import { renderer, textOf, type Element as FakeElement } from "./support/fakeDom.js";
import { createCommandsCache, COMMANDS_CACHE_STORAGE_KEY, COMMANDS_CACHE_VERSION } from "../src/discovery/commandsCache.js";
import type { WorkspaceStateLike } from "../src/discovery/consent.js";
import type { SlashCommandView } from "../src/domain/acpProjection.js";
import { waitFor } from "./support/waitFor.js";

const CACHED: SlashCommandView[] = [
  { name: "build", description: "Build it", inputHint: "target" },
  { name: "run", description: "Run the thing" },
];
const LIVE: SlashCommandView[] = [{ name: "deploy", description: "Deploy" }];

type Frame = { t?: string; view?: string; chatId?: string; availableCommands?: SlashCommandView[] | null };

function lastViewFrame(posts: Record<string, unknown>[], chatId: string): Frame | undefined {
  const frames = posts.filter((p) => p.t === "view" && (p as Frame).view === "show-chat" && (p as Frame).chatId === chatId) as Frame[];
  return frames[frames.length - 1];
}

function lastCommandsMeta(posts: Record<string, unknown>[]): SlashCommandView[] | null | undefined {
  const metas = posts.filter((p) => p.t === "session-meta" && (p as Frame).availableCommands !== undefined) as Frame[];
  return metas[metas.length - 1]?.availableCommands;
}

async function disposeAll(h: HostHarness): Promise<void> {
  await Promise.all(h.registry.all().map((e) => e.chat.dispose()));
}

/** Delivers a raw session/update notification from the agent side. */
function deliverCommands(h: HostHarness, chatId: string, availableCommands: unknown): void {
  h.toolsFor(chatId).deliver({ sessionId: "s1", update: { sessionUpdate: "available_commands_update", availableCommands } });
}

function typeSlash(dom: ReturnType<typeof renderer>, text: string): void {
  const input = dom.root.find((e) => e.dataset.role === "composer-input") as FakeElement | undefined;
  assert.ok(input, "composer rendered from host posts");
  input!.value = text;
  input!.dispatch("input");
}

describe("slashCommandSeed (Quick 261007-jom)", () => {
  it("a fresh provisional chat of a previously-seen agent completes '/' from the cache", async () => {
    const h = loadHostPanel(undefined, undefined, { cachedCommands: () => CACHED });
    try {
      const chatId = await startChat(h);
      const frame = lastViewFrame(h.posts, chatId);
      assert.ok(frame, "view frame posted");
      assert.deepEqual(frame!.availableCommands, CACHED, "frame seeds cached commands before the first send");
      // Renderer outcome: '/' opens the popup and completes the cached name.
      const dom = renderer(false);
      for (const p of h.posts) dom.receive(p);
      typeSlash(dom, "/b");
      const popup = dom.root.find((e) => e.dataset.role === "slash-popup");
      assert.ok(popup, "popup opens from the seeded list");
      const rows = popup!.querySelectorAll(".slash-opt") ?? [];
      assert.equal(rows.length, 1);
      assert.ok(textOf(rows[0]).includes("build"), "completes the cached command");
    } finally { await disposeAll(h); }
  });

  it("the first live available_commands_update replaces the seed", async () => {
    const h = loadHostPanel(undefined, undefined, { cachedCommands: () => CACHED });
    try {
      const chatId = await startChatted(h);
      deliverCommands(h, chatId, [{ name: "deploy", description: "Deploy" }]);
      await waitFor(() => lastCommandsMeta(h.posts)?.[0]?.name === "deploy", "live list to land");
      const dom = renderer(false);
      for (const p of h.posts) dom.receive(p);
      typeSlash(dom, "/b");
      const staleRows = dom.root.find((e) => e.dataset.role === "slash-popup")?.querySelectorAll(".slash-opt") ?? [];
      assert.equal(staleRows.length, 0, "no stale seeded 'build' row");
      typeSlash(dom, "/d");
      const rows = dom.root.find((e) => e.dataset.role === "slash-popup")?.querySelectorAll(".slash-opt") ?? [];
      assert.equal(rows.length, 1, "live command completes instead");
      assert.ok(textOf(rows[0]).includes("deploy"));
    } finally { await disposeAll(h); }
  });

  it("a never-cached agent stays null — no popup, no false 'no commands' hint", async () => {
    const h = loadHostPanel();
    try {
      const chatId = await startChat(h);
      const frame = lastViewFrame(h.posts, chatId);
      assert.ok(frame, "view frame posted");
      assert.strictEqual(frame!.availableCommands, null, "null means 'not yet known' — never a seeded []");
      const dom = renderer(false);
      for (const p of h.posts) dom.receive(p);
      typeSlash(dom, "/b");
      assert.equal(dom.root.find((e) => e.dataset.role === "slash-popup"), undefined, "no popup");
      assert.equal(dom.root.find((e) => e.dataset.role === "slash-empty-hint"), undefined, "no empty hint — the agent was never observed");
    } finally { await disposeAll(h); }
  });

  it("an agent that advertised [] live seeds [] and the renderer shows the empty hint", async () => {
    const h = loadHostPanel(undefined, undefined, { cachedCommands: () => [] });
    try {
      const chatId = await startChat(h);
      const frame = lastViewFrame(h.posts, chatId);
      assert.deepEqual(frame!.availableCommands, [], "a live [] observation is cached and re-seeded");
      const dom = renderer(false);
      for (const p of h.posts) dom.receive(p);
      typeSlash(dom, "/b");
      assert.equal(dom.root.find((e) => e.dataset.role === "slash-popup"), undefined);
      const hint = dom.root.find((e) => e.dataset.role === "slash-empty-hint");
      assert.ok(hint, "empty hint shown — [] was a real observation");
      assert.ok(hint!.textContent!.includes("no slash commands"));
    } finally { await disposeAll(h); }
  });
});

describe("commandsCache unit (Quick 261007-jom)", () => {
  function memoryState(): WorkspaceStateLike & { store: Map<string, unknown>; writes: { key: string; value: unknown }[] } {
    const store = new Map<string, unknown>();
    const writes: { key: string; value: unknown }[] = [];
    return {
      store,
      writes,
      get: (key: string) => store.get(key),
      update: (key: string, value: unknown) => {
        store.set(key, value);
        writes.push({ key, value });
      },
    };
  }

  it("round-trips a snapshot through workspaceState (versioned read)", async () => {
    const state = memoryState();
    const a = createCommandsCache(state);
    a.update("demo-agent", CACHED);
    await a.flush();
    const b = createCommandsCache(state);
    assert.deepEqual(b.get("demo-agent"), CACHED, "a fresh cache reads the persisted snapshot");
    assert.deepEqual(state.store.get(COMMANDS_CACHE_STORAGE_KEY), {
      version: COMMANDS_CACHE_VERSION,
      agents: { "demo-agent": CACHED },
    });
  });

  it("drops the whole agent entry on any malformed item; wrong version resets", async () => {
    const state = memoryState();
    const a = createCommandsCache(state);
    a.update("demo-agent", CACHED);
    await a.flush();
    // Corrupt one item of the persisted payload, then read through a new cache.
    const raw = state.store.get(COMMANDS_CACHE_STORAGE_KEY) as { agents: Record<string, unknown[]> };
    raw.agents["demo-agent"][0] = { name: 7, description: "bad" };
    assert.equal(createCommandsCache(state).get("demo-agent"), undefined, "malformed item drops the agent entry");
    state.store.set(COMMANDS_CACHE_STORAGE_KEY, { version: 99, agents: raw.agents });
    assert.equal(createCommandsCache(state).get("demo-agent"), undefined, "version mismatch resets");
  });

  it("caches [] (a real observation) and returns it", () => {
    const state = memoryState();
    const cache = createCommandsCache(state);
    cache.update("demo-agent", []);
    assert.deepEqual(cache.get("demo-agent"), [], "empty is not treated as absent");
  });

  it("sameView is a no-op write; a changed list writes once", () => {
    const state = memoryState();
    const cache = createCommandsCache(state);
    cache.update("demo-agent", CACHED);
    assert.equal(state.writes.length, 1);
    cache.update("demo-agent", JSON.parse(JSON.stringify(CACHED)));
    assert.equal(state.writes.length, 1, "identical consecutive snapshot is a no-op");
    cache.update("demo-agent", LIVE);
    assert.equal(state.writes.length, 2);
    assert.deepEqual(cache.get("demo-agent"), LIVE);
  });
});

describe("slashCommandSeed hardening (Quick 261007-jom, task 2)", () => {
  it("cache is keyed by agentName, never global; the panel queries with the chat's agentName", async () => {
    const state = memoryStateForTask2();
    const cache = createCommandsCache(state);
    cache.update("agent-a", [{ name: "x", description: "X" }]);
    cache.update("agent-b", [{ name: "y", description: "Y" }]);
    assert.deepEqual(cache.get("agent-a")!.map((c) => c.name), ["x"]);
    assert.deepEqual(cache.get("agent-b")!.map((c) => c.name), ["y"], "per-agent isolation");

    const askedAgents: string[] = [];
    const h = loadHostPanel(undefined, undefined, {
      cachedCommands: (agentName) => {
        askedAgents.push(agentName);
        return cache.get(agentName);
      },
    });
    try {
      const chatId = await startChat(h);
      const frame = lastViewFrame(h.posts, chatId);
      assert.ok(askedAgents.includes("demo-agent"), "the panel resolves the chat's registry agentName");
      assert.equal(cache.get("demo-agent"), undefined, "an unseen agent seeds nothing (null path)");
      assert.strictEqual(frame!.availableCommands, null);
    } finally { await disposeAll(h); }
  });

  it("an established chat's captured commands win over a stale cache entry", async () => {
    const h = loadHostPanel(undefined, undefined, { cachedCommands: () => CACHED });
    try {
      const chatId = await startChatted(h);
      deliverCommands(h, chatId, [{ name: "live", description: "Live" }]);
      await waitFor(() => lastCommandsMeta(h.posts)?.[0]?.name === "live", "live capture to land");
      // A cache mutation after capture must not regress the frames.
      const dom = renderer(false);
      for (const p of h.posts) dom.receive(p);
      typeSlash(dom, "/b");
      const staleRows = dom.root.find((e) => e.dataset.role === "slash-popup")?.querySelectorAll(".slash-opt") ?? [];
      assert.equal(staleRows.length, 0, "stale cached 'build' never resurfaces");
      typeSlash(dom, "/l");
      const rows = dom.root.find((e) => e.dataset.role === "slash-popup")?.querySelectorAll(".slash-opt") ?? [];
      assert.equal(rows.length, 1, "captured state wins in commandsOf");
      assert.ok(textOf(rows[0]).includes("live"));
    } finally { await disposeAll(h); }
  });

  it("onCommands fires once for identical consecutive ops and again on change", async () => {
    const seen: SlashCommandView[][] = [];
    const h = loadHostPanel(undefined, undefined, {
      onCommands: (cmds) => seen.push(cmds.map((c) => ({ ...c }))),
    });
    try {
      const chatId = await startChatted(h);
      deliverCommands(h, chatId, [{ name: "build", description: "Build it" }]);
      deliverCommands(h, chatId, [{ name: "build", description: "Build it" }]);
      deliverCommands(h, chatId, [{ name: "run", description: "Run" }]);
      await waitFor(() => lastCommandsMeta(h.posts)?.[0]?.name === "run", "final list to land");
      assert.deepEqual(
        seen.map((l) => l.map((c) => c.name)),
        [["build"], ["run"]],
        "deduped at the seam — no duplicate cache writes",
      );
    } finally { await disposeAll(h); }
  });

  it("options flow untouched: a fresh chat still prefills sessionOptions (HIST-07 guard)", async () => {
    const h = loadHostPanel(undefined, undefined, {
      cachedOptions: () => ({
        source: "configOptions" as const,
        options: [{
          id: "model", name: "Model", category: "model", currentValue: "x",
          values: [{ value: "x", label: "Small" }, { value: "y", label: "Large" }],
        }],
      }),
      cachedCommands: () => CACHED,
    });
    try {
      const chatId = await startChat(h);
      const frame = lastViewFrame(h.posts, chatId) as Frame & { sessionOptions?: { source: string } };
      assert.ok(frame!.sessionOptions && frame!.sessionOptions.source === "configOptions",
        "optionsOf/prefillSessionOptions behavior unchanged alongside the commands seed");
      assert.deepEqual(frame!.availableCommands, CACHED, "both seeds flow together");
    } finally { await disposeAll(h); }
  });
});

function memoryStateForTask2(): WorkspaceStateLike {
  const store = new Map<string, unknown>();
  return {
    get: (key: string) => store.get(key),
    update: (key: string, value: unknown) => { store.set(key, value); },
  };
}
