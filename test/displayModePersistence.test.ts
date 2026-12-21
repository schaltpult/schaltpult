// The display-mode panel port (PanelDeps.displayDefaults / persistDisplayMode):
// the host resolves the starting modes, the renderer's ui/display-mode report
// is persisted and answered with a session-meta re-seed.

import assert from "node:assert/strict";
import { describe, it } from "mocha";
import { loadHostPanel, startChat, startChatted, activateChat, flushTwice, waitFor, type HostHarness } from "./support/panelHostHarness.js";
import type { DisplayDefaults } from "../src/wire/displayModes.js";
import { carriesDisplayDefaults, type DisplayModeKind, type VisibilityMode } from "../src/wire/visibilityMode.js";
import { createDisplayModeState, DISPLAY_MODES_STATE_KEY } from "../src/vscode/displayModeState.js";
import { memoryState } from "./support/memoryState.js";

type Cycle = { kind: DisplayModeKind; mode: VisibilityMode };

function panel(opts: { displayDefaults?: () => DisplayDefaults; persistDisplayMode?: boolean } = {}): {
  h: HostHarness; persisted: Cycle[];
} {
  const persisted: Cycle[] = [];
  const h = loadHostPanel(undefined, undefined, {
    displayDefaults: opts.displayDefaults,
    ...(opts.persistDisplayMode === false ? {} : { persistDisplayMode: (kind: DisplayModeKind, mode: VisibilityMode) => { persisted.push({ kind, mode }); } }),
  });
  return { h, persisted };
}

const sessionMetas = (h: HostHarness): Record<string, unknown>[] => h.posts.filter((p) => p.t === "display-defaults");
const lastChatView = (h: HostHarness): Record<string, unknown> =>
  [...h.posts].reverse().find((p) => p.t === "view" && p.view === "show-chat") as Record<string, unknown>;

describe("display-mode panel port", () => {
  it("a valid intent on show-chat forwards (kind, mode) to persistDisplayMode and posts a display-defaults frame", async () => {
    let current: DisplayDefaults = { reasoningMode: "auto", toolMode: "auto" };
    const { h, persisted } = panel({ displayDefaults: () => current });
    const chatId = await startChatted(h);
    const before = sessionMetas(h).length;
    await h.receive({ command: "ui/display-mode", kind: "tool", mode: "show" });
    assert.deepEqual(persisted, [{ kind: "tool", mode: "show" }]);
    current = { reasoningMode: "auto", toolMode: "show" };
    await h.receive({ command: "ui/display-mode", kind: "reasoning", mode: "auto" });
    assert.deepEqual(persisted, [{ kind: "tool", mode: "show" }, { kind: "reasoning", mode: "auto" }]);
    const metas = sessionMetas(h);
    assert.equal(metas.length, before + 2, "one meta push per valid cycle");
    const last = metas[metas.length - 1];
    assert.equal("chatId" in last, false, "the frame carries no per-chat state");
    assert.notEqual(chatId, "");
    assert.deepEqual(last.displayDefaults, { reasoningMode: "auto", toolMode: "show" });
    assert.deepEqual(Object.keys(last.displayDefaults as object).sort(), ["reasoningMode", "toolMode"]);
  });

  it("show-chat view posts carry displayDefaults", async () => {
    const { h } = panel({ displayDefaults: () => ({ reasoningMode: "collapsed", toolMode: "hide" }) });
    const chatId = await startChatted(h);
    assert.deepEqual(lastChatView(h).displayDefaults, { reasoningMode: "collapsed", toolMode: "hide" });
    await h.receive({ command: "webview/ready" });
    assert.deepEqual(lastChatView(h).displayDefaults, { reasoningMode: "collapsed", toolMode: "hide" }, "the replay tail carries them");
    await activateChat(h, chatId);
    assert.deepEqual(lastChatView(h).displayDefaults, { reasoningMode: "collapsed", toolMode: "hide" }, "a re-presentation carries them");
  });

  it("a rejected intent persists nothing and posts nothing", async () => {
    const { h, persisted } = panel({ displayDefaults: () => ({ reasoningMode: "show", toolMode: "hide" }) });
    await startChatted(h);
    for (const payload of [
      { command: "ui/display-mode", kind: "tool", mode: "Show" },
      { command: "ui/display-mode", kind: "tools", mode: "show" },
      { command: "ui/display-mode", kind: "tool" },
      { command: "ui/display-mode", kind: "tool", mode: "show", chatId: "c" },
    ]) {
      const before = h.posts.length;
      await h.receive(payload);
      assert.equal(h.posts.length, before, JSON.stringify(payload));
    }
    assert.deepEqual(persisted, []);
  });

  it("with both deps absent no frame carries displayDefaults and nothing throws", async () => {
    const { h } = panel({ persistDisplayMode: false });
    await startChatted(h);
    assert.equal("displayDefaults" in lastChatView(h), false, "no dep, no key");
    await startChat(h);
    assert.equal("displayDefaults" in lastChatView(h), false);
    const before = sessionMetas(h).length;
    await h.receive({ command: "ui/display-mode", kind: "tool", mode: "show" });
    assert.equal(sessionMetas(h).length, before, "no defaults dep, no defaults frame");
    assert.equal(h.posts.filter((p) => "displayDefaults" in p).length, 0);
  });

  it("with only the defaults dep a cycle posts a defaults frame carrying them", async () => {
    const h = loadHostPanel(undefined, undefined, { displayDefaults: () => ({ reasoningMode: "hide", toolMode: "auto" }) });
    await startChatted(h);
    const metas = sessionMetas(h).length;
    await h.receive({ command: "ui/display-mode", kind: "tool", mode: "collapsed" });
    assert.equal(sessionMetas(h).length, metas + 1);
    assert.deepEqual(sessionMetas(h).at(-1)!.displayDefaults, { reasoningMode: "hide", toolMode: "auto" });
  });
});

describe("display-mode carrier frames", () => {
  it("the panel posts displayDefaults exactly on the frames carriesDisplayDefaults selects", async () => {
    const defaults: DisplayDefaults = { reasoningMode: "collapsed", toolMode: "hide" };
    const h = loadHostPanel(undefined, undefined, { displayDefaults: () => defaults });
    try {
      const chatId = await startChatted(h);
      const tools = h.toolsFor(chatId);
      // session-meta: a usage update re-posts the focused chat's meta.
      tools.mock.emitSessionUpdate("s1", { sessionUpdate: "usage_update", used: 10, size: 100 });
      await flushTwice();
      // show-child: announce a child and display it.
      await waitFor(() => (tools.mock.received.prompt.length === 1 ? true : undefined));
      tools.mock.announceSubagent("s1", "child-1", { title: "Researcher", state: { state: "running" }, capabilities: { cancel: {} } });
      const childId = await waitFor(() => h.panel.overview.childIdsByChat()[chatId]?.[0]);
      assert.notEqual(h.panel.overview.activateChild(chatId, childId), false);
      await flushTwice();

      const seen = new Set<string>();
      for (const post of h.posts) {
        const kind = post.t === "view" ? `view:${String(post.view)}` : String(post.t);
        seen.add(kind);
        if (post.t === "display-defaults") continue; // its own payload, not a stamp
        assert.equal("displayDefaults" in post, carriesDisplayDefaults(post), `${kind} carries displayDefaults iff the predicate selects it`);
        if (carriesDisplayDefaults(post)) assert.deepEqual(post.displayDefaults, defaults, kind);
      }
      for (const carrier of ["view:show-chat", "view:show-child", "session-meta"]) assert.ok(seen.has(carrier), `the run posted ${carrier}`);
      assert.ok([...seen].some((kind) => !carriesDisplayDefaults({ t: kind.startsWith("view:") ? "view" : kind, view: kind.slice(5) })), "the run also posted non-carrier frames");
    } finally {
      h.dispose();
    }
  });
});

// The deps are built exactly as extension.ts builds them: the store over one
// memento, resolved against the two response*Display settings.
describe("display-mode VS Code composition", () => {
  type Settings = { reasoning?: unknown; tool?: unknown };
  type Memento = { get(key: string): unknown; update(key: string, value: unknown): Thenable<void> | void; writes: { key: string; value: unknown }[] };

  const memento = (initial?: unknown): Memento => {
    const m = memoryState({ clone: true });
    if (initial !== undefined) m.update(DISPLAY_MODES_STATE_KEY, initial);
    m.writes.length = 0;
    return m;
  };
  const host = (m: Memento, settings: Settings = {}): HostHarness => {
    const displayModes = createDisplayModeState(m);
    return loadHostPanel(undefined, undefined, {
      displayDefaults: () => displayModes.defaults({ reasoningMode: settings.reasoning, toolMode: settings.tool }),
      persistDisplayMode: (kind, mode) => displayModes.cycle(kind, mode),
    });
  };
  const secondChat = async (h: HostHarness): Promise<string> => {
    h.panel.commands.newConversation();
    await h.receive({ command: "welcome/click", name: "demo-agent", cwdDir: "/w" });
    const shown = [...h.posts].reverse().find((p) => p.t === "view" && p.view === "show-chat") as { chatId?: string };
    assert.equal(typeof shown.chatId, "string", "the second chat is presented");
    return shown.chatId!;
  };
  const defaultsOf = (h: HostHarness): unknown => lastChatView(h).displayDefaults;

  it("a tool cycle in chat A seeds a new chat B and survives a restart", async () => {
    const m = memento();
    const a = host(m);
    try {
      const chatA = await startChatted(a);
      await a.receive({ command: "ui/display-mode", kind: "tool", mode: "show" });
      const b = await secondChat(a);
      assert.notEqual(b, chatA);
      assert.deepEqual(defaultsOf(a), { reasoningMode: "auto", toolMode: "show" });
    } finally {
      a.dispose();
    }
    const restarted = host(m);
    try {
      await startChatted(restarted);
      assert.deepEqual(defaultsOf(restarted), { reasoningMode: "auto", toolMode: "show" }, "a restart starts at show");
    } finally {
      restarted.dispose();
    }
  });

  it("the setting seeds a fresh install; one cycle to auto replaces it", async () => {
    const m = memento();
    const h = host(m, { reasoning: "collapsed" });
    try {
      await startChatted(h);
      assert.deepEqual(defaultsOf(h), { reasoningMode: "collapsed", toolMode: "auto" });
      await h.receive({ command: "ui/display-mode", kind: "reasoning", mode: "auto" });
      await secondChat(h);
      assert.deepEqual(defaultsOf(h), { reasoningMode: "auto", toolMode: "auto" });
      assert.deepEqual(m.get(DISPLAY_MODES_STATE_KEY), { reasoningMode: "auto" });
    } finally {
      h.dispose();
    }
  });

  it("cycling one slot never writes the other", async () => {
    const m = memento({ toolMode: "hide" });
    const h = host(m);
    try {
      await startChatted(h);
      await h.receive({ command: "ui/display-mode", kind: "reasoning", mode: "show" });
      assert.deepEqual(m.get(DISPLAY_MODES_STATE_KEY), { reasoningMode: "show", toolMode: "hide" });
      await h.receive({ command: "ui/display-mode", kind: "tool", mode: "collapsed" });
      assert.deepEqual(m.get(DISPLAY_MODES_STATE_KEY), { reasoningMode: "show", toolMode: "collapsed" });
    } finally {
      h.dispose();
    }
  });

  it("a corrupt memento value falls back to the setting / auto without throwing", async () => {
    for (const value of ["bogus", [], { reasoningMode: 42 }]) {
      const h = host(memento(value), { reasoning: "collapsed", tool: "hide" });
      try {
        await startChatted(h);
        assert.deepEqual(defaultsOf(h), { reasoningMode: "collapsed", toolMode: "hide" }, JSON.stringify(value));
      } finally {
        h.dispose();
      }
    }
    const fresh = host(memento("bogus"));
    try {
      await startChatted(fresh);
      assert.deepEqual(defaultsOf(fresh), { reasoningMode: "auto", toolMode: "auto" });
    } finally {
      fresh.dispose();
    }
  });

  it("a cycle in A pushes a defaults frame with the new defaults and re-presenting B carries them", async () => {
    const h = host(memento());
    try {
      const a = await startChatted(h);
      const b = await secondChat(h);
      const metasBefore = sessionMetas(h).length;
      await h.receive({ command: "ui/display-mode", kind: "reasoning", mode: "hide" });
      const metas = sessionMetas(h);
      assert.equal(metas.length, metasBefore + 1, "one defaults push");
      assert.notEqual(b, "");
      assert.deepEqual(metas.at(-1)!.displayDefaults, { reasoningMode: "hide", toolMode: "auto" });
      await activateChat(h, a);
      assert.deepEqual(defaultsOf(h), { reasoningMode: "hide", toolMode: "auto" });
    } finally {
      h.dispose();
    }
  });

  it("a forged intent changes nothing in the memento", async () => {
    const m = memento({ toolMode: "hide" });
    const h = host(m);
    try {
      await startChatted(h);
      for (const payload of [
        { command: "ui/display-mode", kind: "tool", mode: "Show" },
        { command: "ui/display-mode", kind: "reasoning", mode: 7 },
      ]) {
        await h.receive(payload);
      }
      assert.deepEqual(m.get(DISPLAY_MODES_STATE_KEY), { toolMode: "hide" });
      assert.deepEqual(m.writes, []);
      assert.deepEqual(defaultsOf(h), { reasoningMode: "auto", toolMode: "hide" });
    } finally {
      h.dispose();
    }
  });
});
