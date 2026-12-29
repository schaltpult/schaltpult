// The one chat surface moves between the sidebar view and an editor tab: the compiled
// panel controller driven through the shared host harness (stub surfaces, real chat
// registry), plus the location state machine over fakes for the timer/shutdown cases.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as path from "node:path";
import { flushTwice, loadHostPanel, startChatted, createStubMemento, type HostHarness } from "./support/panelHostHarness.js";
import {
  CHAT_IN_EDITOR_CONTEXT_KEY,
  CHAT_LOCATION_STATE_KEY,
  CHAT_PANEL_VIEW_TYPE,
  createChatLocation,
  type ChatLocationDeps,
} from "../src/vscode/chatLocation.js";
import { adaptPanel } from "../src/vscode/chatSurface.js";
import { RESET_CLEAR_STATE_FRAME, RESET_STATE_CLEARED_COMMAND } from "../src/wire/resetState.js";
import { createRecordingLog } from "./support/recordingLog.js";

const FOCUS = "schaltpult.chat.view.focus";
const keyValues = (h: HostHarness): unknown[] =>
  h.contextKeys.filter((k) => k.key === CHAT_IN_EDITOR_CONTEXT_KEY).map((k) => k.value);
const lastShowChat = (posts: Record<string, unknown>[]) =>
  posts.filter((p) => p.t === "view" && p.view === "show-chat").at(-1) as { chatId?: string; draft?: string | null; composerHeight?: number } | undefined;

async function withHost(
  run: (h: HostHarness, chatId: string) => Promise<void>,
  opts?: Parameters<typeof loadHostPanel>[2],
): Promise<void> {
  const h = loadHostPanel(undefined, undefined, opts);
  try {
    const chatId = await startChatted(h);
    await h.receive({ command: "chat/draft", chatId, text: "half a thought" });
    await run(h, chatId);
  } finally {
    await Promise.all(h.registry.all().map((e) => e.chat.dispose()));
    h.dispose();
  }
}

describe("chat location: sidebar <-> editor tab", () => {
  it("opens the tab with the chat and draft, hides the sidebar view, and moves back", async () => {
    await withHost(async (h, chatId) => {
      await h.panel.location.openInEditor();
      const tab = h.tab()!;
      assert.ok(tab, "a tab exists");
      assert.deepEqual(h.tabRequests.map((r) => [r.viewType, r.viewColumn]), [[CHAT_PANEL_VIEW_TYPE, -1]], "created in the active group");
      const options = h.tabRequests[0]!.options as { enableScripts?: boolean; retainContextWhenHidden?: boolean };
      assert.equal(options.enableScripts, true);
      assert.equal(options.retainContextWhenHidden, undefined, "no retainContextWhenHidden");
      assert.ok(tab.iconPath, "the Schaltpult icon is set");
      assert.match(tab.html(), /Content-Security-Policy/, "same CSP shell");
      assert.match(tab.html(), /<div id="app">/);
      assert.deepEqual(keyValues(h), [false, true], "key unset at start, set once the tab is attached");
      assert.equal(h.workspaceState.get(CHAT_LOCATION_STATE_KEY), "editor");
      const shown = lastShowChat(tab.posts);
      assert.equal(shown?.chatId, chatId, "the tab shows the selected chat");
      assert.equal(shown?.draft, "half a thought", "the draft survives the move");
      // The new document lands on the latest message via the ready ping.
      await tab.send({ command: "webview/ready" });
      assert.ok(tab.posts.some((p) => p.t === "reveal"), "reveal after the new document is ready");
      assert.ok(h.logEntries.some((l) => l.level === "info" && /sidebar -> editor/.test(l.line)), "one info line per move");

      await h.panel.location.moveToSidebar();
      assert.equal(tab.disposed, true, "the tab is closed");
      assert.equal(h.workspaceState.get(CHAT_LOCATION_STATE_KEY), "sidebar");
      const order = h.commandCalls.map((c) => (c.command === "setContext" && c.args[1] === false ? "key-off" : c.command)).filter((c) => c === "key-off" || c === FOCUS);
      assert.deepEqual(order.slice(-2), ["key-off", FOCUS], "the key flips before the focus command");
      h.reResolve(); // VS Code resolves the revealed view again
      assert.equal(lastShowChat(h.sidebar.posts)?.draft, "half a thought", "the sidebar shows the same chat and draft");
      assert.equal(h.registry.all().length, 1, "no chat was stopped");
    });
  });

  it("closing the tab with X restores the sidebar without taking focus", async () => {
    await withHost(async (h) => {
      await h.panel.location.openInEditor();
      const focusBefore = h.commandCalls.filter((c) => c.command === FOCUS).length;
      h.tab()!.dispose(); // the user's X
      await flushTwice();
      assert.equal(h.workspaceState.get(CHAT_LOCATION_STATE_KEY), undefined, "X remembers nothing: the setting decides in the next window");
      assert.equal(keyValues(h).at(-1), false);
      assert.equal(h.commandCalls.filter((c) => c.command === FOCUS).length, focusBefore, "no focus command");
      h.reResolve();
      assert.equal(lastShowChat(h.sidebar.posts)?.draft, "half a thought");
      assert.equal(h.registry.all().length, 1);
    });
  });

  it("a retired surface's late dispose, visibility and message are inert", async () => {
    await withHost(async (h, chatId) => {
      await h.panel.location.openInEditor();
      const tab = h.tab()!;
      assert.deepEqual(h.sidebar.liveListeners(), { dispose: 0, visibility: 1, message: 0 }, "only the dormant visibility watch is left on the retired view");
      const popupBefore = h.popupKeys.length;
      h.sidebar.sendLate({ command: "chat/draft", chatId, text: "stale" });
      h.sidebar.dispose();
      h.sidebar.setVisible(false);
      await flushTwice();
      assert.equal(h.popupKeys.length, popupBefore, "the late dispose touched no popup key");
      const tabPosts = tab.posts.length;
      const sidebarPosts = h.sidebar.posts.length;
      h.panel.notify("chats.none-open");
      assert.ok(tab.posts.length > tabPosts, "host posts still reach the tab");
      assert.equal(h.sidebar.posts.length, sidebarPosts, "and nothing reaches the retired view");
      tab.setVisible(false);
      tab.setVisible(true);
      assert.equal(lastShowChat(tab.posts)?.draft, "half a thought", "the stale message did not overwrite the draft");

      // The tab retired by a move: its late events are inert against the sidebar.
      await h.panel.location.moveToSidebar({ focus: false });
      h.reResolve();
      const keyCount = h.contextKeys.length;
      tab.sendLate({ command: "chat/draft", chatId, text: "stale-tab" });
      tab.dispose();
      await flushTwice();
      assert.equal(h.contextKeys.length, keyCount, "no context key is touched by the retired tab");
      h.sidebar.setVisible(false);
      h.sidebar.setVisible(true);
      assert.equal(lastShowChat(h.sidebar.posts)?.draft, "half a thought");
    });
  });

  it("a hidden tab replays when it becomes visible again; a focus-only change does not", async () => {
    await withHost(async (h) => {
      await h.panel.location.openInEditor();
      const tab = h.tab()!;
      tab.setVisible(false);
      const before = tab.posts.length;
      tab.setVisible(true);
      assert.ok(tab.posts.length > before, "visible again: the view is replayed");
      assert.equal(lastShowChat(tab.posts)?.draft, "half a thought");
      const settled = tab.posts.length;
      tab.fireViewState();
      assert.equal(tab.posts.length, settled, "no replay without a visibility flip");
    });
  });

  it("a hidden editor tab reveals once after webview/ready, following the show-chat replay", async () => {
    await withHost(async (h) => {
      await h.panel.location.openInEditor();
      const tab = h.tab()!;
      await tab.send({ command: "webview/ready" }); // consume the move's pending reveal
      const mark = tab.posts.length;
      tab.setVisible(false);
      tab.setVisible(true);
      const shown = tab.posts.slice(mark);
      assert.ok(shown.some((p) => p.t === "view" && p.view === "show-chat"), "the show replays the view");
      assert.equal(shown.some((p) => p.t === "reveal"), false, "no early reveal before the reloaded document is ready");

      await tab.send({ command: "webview/ready" });
      const readyPosts = tab.posts.slice(mark);
      const reveals = readyPosts.filter((p) => p.t === "reveal");
      assert.equal(reveals.length, 1, "exactly one reveal");
      const revealAt = readyPosts.findIndex((p) => p.t === "reveal");
      const replayAt = readyPosts.map((p) => p.t === "view" && p.view === "show-chat").lastIndexOf(true);
      assert.ok(replayAt >= 0 && revealAt > replayAt, "the reveal follows the replay frame");

      const settled = tab.posts.length;
      await tab.send({ command: "webview/ready" });
      assert.equal(tab.posts.slice(settled).some((p) => p.t === "reveal"), false, "a second ready posts no reveal");
    });
  });

  it("revealPanel routes by location and keeps the tab's column", async () => {
    await withHost(async (h) => {
      await h.panel.location.reveal();
      assert.ok(h.commandCalls.some((c) => c.command === FOCUS), "sidebar: focuses the view");
      assert.equal(h.tabRequests.length, 0);

      await h.panel.location.openInEditor();
      const focusCount = h.commandCalls.filter((c) => c.command === FOCUS).length;
      await h.panel.location.reveal();
      assert.deepEqual(h.tab()!.reveals.at(-1), { viewColumn: undefined, preserveFocus: false }, "tab: revealed in its own column");
      assert.equal(h.commandCalls.filter((c) => c.command === FOCUS).length, focusCount, "the sidebar view is not focused");
      await h.panel.location.openInEditor();
      assert.equal(h.tabRequests.length, 1, "already open: revealed, not recreated");
    });
  });

  it("a remembered editor location with no tab: revealPanel opens the tab", async () => {
    const state = createStubMemento();
    state.values.set(CHAT_LOCATION_STATE_KEY, "editor");
    const h = loadHostPanel(undefined, undefined, { workspaceState: state });
    try {
      assert.equal(keyValues(h)[0], true, "the key follows the remembered location early");
      assert.equal(h.panel.location.location(), "editor");
      await h.panel.location.reveal();
      assert.equal(h.tabRequests.length, 1);
      assert.equal(h.commandCalls.filter((c) => c.command === FOCUS).length, 0);
    } finally {
      h.dispose();
    }
  });

  it("opening the tab closes a background chat tab VS Code has not restored, and no other", async () => {
    await withHost(async (h) => {
      const stale = h.addUnrestoredTab(`mainThreadWebview-${CHAT_PANEL_VIEW_TYPE}`);
      h.addUnrestoredTab("mainThreadWebview-someone.else");
      await h.panel.location.reveal();
      assert.deepEqual(h.closedTabs, [], "the sidebar holds the chat: nothing to replace");
      await h.panel.location.openInEditor();
      assert.deepEqual(h.closedTabs, [stale]);
    });
  });

  it("a failed tab creation falls back to the sidebar and remembers nothing", async () => {
    await withHost(async (h, chatId) => {
      h.failNextTab(new Error("boom"));
      await h.panel.location.openInEditor();
      assert.equal(h.tab(), undefined);
      assert.notEqual(h.workspaceState.get(CHAT_LOCATION_STATE_KEY), "editor");
      assert.equal(keyValues(h).at(-1), false, "the sidebar view stays visible");
      assert.ok(h.commandCalls.some((c) => c.command === FOCUS), "and is focused");
      assert.ok(h.logEntries.some((l) => l.level === "error" && /boom/.test(l.line)));
      const before = h.sidebar.posts.length;
      h.panel.notify("chats.none-open");
      assert.ok(h.sidebar.posts.length > before, "the sidebar is still the surface");
    });
  });

  it("restores a tab through the serializer, adopts its state, and disposes a duplicate", async () => {
    await withHost(async (h) => {
      const first = await h.restoreTab({ composerHeight: 200 });
      assert.equal(h.panel.location.hasTab(), true);
      assert.equal(lastShowChat(first.posts)?.composerHeight, 200, "composerHeight comes from the serializer state");
      assert.equal(keyValues(h).at(-1), true);
      assert.equal(h.workspaceState.get(CHAT_LOCATION_STATE_KEY), "editor");
      assert.ok(first.iconPath, "a restored tab gets its icon back");

      const dup = await h.restoreTab({});
      assert.equal(dup.disposed, true, "the duplicate is disposed");
      assert.equal(first.disposed, false, "the first tab stays the one surface");
      assert.equal(dup.posts.length, 0);
      assert.equal(h.workspaceState.get(CHAT_LOCATION_STATE_KEY), "editor", "disposing the duplicate is not a close of the tab");
    });
  });

  it("window shutdown does not count as the user closing the tab", async () => {
    await withHost(async (h) => {
      await h.panel.location.openInEditor();
      h.dispose(); // extension deactivation disposes the subscriptions first
      h.tab()!.dispose();
      await flushTwice();
      assert.equal(h.workspaceState.get(CHAT_LOCATION_STATE_KEY), "editor");
    });
  });

  it("a sidebar resolve while the tab holds the chat stays a placeholder (one surface)", async () => {
    await withHost(async (h, chatId) => {
      await h.panel.location.openInEditor();
      const tabPosts = h.tab()!.posts.length;
      h.reResolve();
      assert.match(h.sidebar.html(), /open in an editor tab/);
      assert.doesNotMatch(h.sidebar.html(), /<div id="app">/);
      h.panel.notify("chats.none-open");
      assert.ok(h.tab()!.posts.length > tabPosts, "the tab is still the surface");
    });
  });

  it("reset-all: the location write is latched, and the state clear works in the tab", async () => {
    await withHost(async (h) => {
      await h.panel.location.openInEditor();
      const tab = h.tab()!;
      const clearing = h.panel.clearWebviewState(500);
      await flushTwice();
      const frame = tab.posts.find((p) => p.t === RESET_CLEAR_STATE_FRAME) as { nonce: string } | undefined;
      assert.ok(frame, "the clear frame went to the tab");
      await tab.send({ command: RESET_STATE_CLEARED_COMMAND, nonce: frame.nonce });
      assert.equal(await clearing, "cleared");

      // A clear pending on a surface that is then retired settles instead of timing out.
      const pending = h.panel.clearWebviewState(5000);
      await h.panel.location.moveToSidebar({ focus: false });
      assert.equal(await pending, "unavailable");

      await h.panel.location.openInEditor();
      h.panel.location.latch();
      await h.workspaceState.update(CHAT_LOCATION_STATE_KEY, undefined); // reset-all clears the memento
      h.tab()!.dispose();
      await flushTwice();
      await h.panel.location.moveToSidebar({ focus: false });
      await h.panel.location.openInEditor();
      assert.equal(h.workspaceState.get(CHAT_LOCATION_STATE_KEY), undefined, "nothing writes the key after the latch");
    });
  });

  it("a default editor opens the tab when the Chat view resolves", () => {
    const h = loadHostPanel(undefined, undefined, { defaultChatLocation: "editor" });
    try {
      const tab = h.tab();
      assert.ok(tab, "resolving the view moved the chat into the editor tab");
      assert.equal(h.workspaceState.get(CHAT_LOCATION_STATE_KEY), "editor");
      assert.equal(h.panel.location.location(), "editor");
      assert.match(h.sidebar.html(), /open in an editor tab/, "the sidebar keeps the placeholder");
      assert.deepEqual(h.tabRequests.map((r) => [r.viewType, r.viewColumn]), [[CHAT_PANEL_VIEW_TYPE, -1]], "created focused in the active group");
    } finally {
      h.dispose();
    }
  });

  it("a remembered location overrides the editor default", async () => {
    const state = createStubMemento();
    state.values.set(CHAT_LOCATION_STATE_KEY, "sidebar");
    const h = loadHostPanel(undefined, undefined, { workspaceState: state, defaultChatLocation: "editor" });
    try {
      assert.equal(h.panel.location.location(), "sidebar");
      assert.equal(h.tabRequests.length, 0, "no tab opens");
      await h.panel.location.reveal();
      assert.ok(h.commandCalls.some((c) => c.command === FOCUS), "the sidebar is focused");
      assert.equal(h.tabRequests.length, 0);
    } finally {
      h.dispose();
    }
  });

  it("changing the default moves the chat without taking focus and supersedes the remembered location", async () => {
    await withHost(async (h) => {
      const oldTab = h.tab()!;
      assert.ok(oldTab, "the editor default opened the tab");
      h.panel.location.setDefaultLocation("sidebar");
      await flushTwice();
      assert.equal(oldTab.disposed, true, "the tab closes");
      assert.equal(h.workspaceState.get(CHAT_LOCATION_STATE_KEY), undefined, "the setting decides, nothing is remembered");
      assert.equal(h.panel.location.location(), "sidebar");
      const focusBefore = h.commandCalls.filter((c) => c.command === FOCUS).length;
      h.panel.location.setDefaultLocation("editor");
      const tab = h.tab()!;
      assert.ok(tab, "the new default opens a tab");
      assert.deepEqual(h.tabRequests.at(-1)?.viewColumn, { viewColumn: -1, preserveFocus: true }, "opened without taking focus");
      assert.equal(h.workspaceState.get(CHAT_LOCATION_STATE_KEY), "editor");
      assert.equal(h.commandCalls.filter((c) => c.command === FOCUS).length, focusBefore, "no focus command");
    }, { defaultChatLocation: "editor" });
  });
});

// --- the state machine alone: timers and shutdown over fakes --------------------

function fakeLocation(initial?: string, overrides?: Partial<ChatLocationDeps>) {
  const values = new Map<string, unknown>(initial === undefined ? [] : [[CHAT_LOCATION_STATE_KEY, initial]]);
  const keys: boolean[] = [];
  const calls: string[] = [];
  const recording = createRecordingLog();
  const surfaces: ReturnType<typeof makeTab>[] = [];
  const timers = new Map<number, () => void>();
  let nextTimer = 0;
  const deps: ChatLocationDeps = {
    state: { get: (k) => values.get(k), update: (k, v) => { values.set(k, v); } },
    setContext: (_k, on) => { keys.push(on); },
    focusSidebar: () => { calls.push("focus"); },
    sidebarVisible: () => false,
    createTab: () => { const t = makeTab(); surfaces.push(t); return adaptPanel(t.panel as never); },
    attach: () => { calls.push("attach"); },
    detach: () => { calls.push("detach"); },
    log: recording.log,
    graceMs: 5,
    schedule: (run) => { const id = ++nextTimer; timers.set(id, run); return id; },
    cancel: (handle) => { timers.delete(handle as number); },
    ...overrides,
  };
  /** Fire the restore-grace timer if it is still pending (a restored tab cancelled it). */
  const fireTimers = (): void => {
    for (const [id, run] of [...timers]) {
      timers.delete(id);
      run();
    }
  };
  return { controller: createChatLocation(deps), values, keys, calls, surfaces, recording, fireTimers };
}

function makeTab() {
  const disposeListeners = new Set<() => void>();
  const panel = {
    webview: {},
    visible: true,
    onDidDispose: (cb: () => void) => { disposeListeners.add(cb); return { dispose: () => disposeListeners.delete(cb) }; },
    onDidChangeViewState: () => ({ dispose() {} }),
    reveal() {},
    dispose() { for (const cb of [...disposeListeners]) cb(); },
  };
  return { panel };
}


describe("chat location state machine", () => {
  it("after the grace period, revealPanel focuses the visible sidebar and opens no tab", async () => {
    const f = fakeLocation("editor", { sidebarVisible: () => true });
    f.controller.start();
    f.fireTimers();
    await f.controller.reveal();
    assert.ok(f.calls.includes("focus"), "the visible sidebar is focused");
    assert.equal(f.surfaces.length, 0, "no tab is created");
    assert.equal(f.values.get(CHAT_LOCATION_STATE_KEY), "editor", "the remembered location stays editor");
    f.controller.adoptRestored(adaptPanel(makeTab().panel as never), undefined);
    assert.equal(f.controller.hasTab(), true, "a stale tab clicked later is still adopted");
    f.controller.dispose();
  });

  it("after the grace period, revealPanel opens the tab when the sidebar is not visible", async () => {
    const f = fakeLocation("editor", { sidebarVisible: () => false });
    f.controller.start();
    f.fireTimers();
    await f.controller.reveal();
    assert.equal(f.surfaces.length, 1, "the tab is created");
    assert.ok(!f.calls.includes("focus"), "the hidden sidebar is not focused");
    f.controller.dispose();
  });

  it("during the grace period, revealPanel opens the tab", async () => {
    const f = fakeLocation("editor", { sidebarVisible: () => true });
    f.controller.start();
    await f.controller.reveal();
    assert.equal(f.surfaces.length, 1, "the tab is created before the grace ends");
    f.controller.dispose();
  });

  it("a remembered editor location without a restored tab shows the sidebar after the grace period", async () => {
    const f = fakeLocation("editor");
    f.controller.start();
    assert.deepEqual(f.keys, [true]);
    f.fireTimers();
    assert.deepEqual(f.keys, [true, false], "never leaves the chat unreachable");
    assert.equal(f.controller.location(), "editor", "the remembered location is untouched");
    assert.equal(f.values.get(CHAT_LOCATION_STATE_KEY), "editor");
    f.controller.dispose();
  });

  it("a tab restored within the grace period keeps the sidebar hidden", async () => {
    const f = fakeLocation("editor");
    f.controller.start();
    f.controller.adoptRestored(adaptPanel(makeTab().panel as never), undefined);
    f.fireTimers();
    assert.deepEqual(f.keys, [true, true]);
    f.controller.dispose();
  });

  it("an editor default keeps the sidebar available until reveal opens the tab", async () => {
    const f = fakeLocation(undefined, { defaultLocation: "editor" });
    f.controller.start();
    assert.deepEqual(f.keys, [false], "no tab exists yet: nothing hides the sidebar");
    assert.equal(f.controller.location(), "editor");
    assert.equal(f.controller.usesEditorDefault(), true);
    await f.controller.reveal();
    assert.equal(f.surfaces.length, 1, "reveal creates the tab");
    assert.equal(f.values.get(CHAT_LOCATION_STATE_KEY), "editor", "the chosen surface is remembered");
    assert.equal(f.controller.usesEditorDefault(), false);
    assert.deepEqual(f.keys, [false, true]);
    f.controller.dispose();
  });

  it("an editor default opens the tab again when a remembered tab was not restored", async () => {
    const f = fakeLocation("editor", { defaultLocation: "editor" });
    f.controller.start();
    assert.equal(f.controller.usesEditorDefault(), false, "the restored tab is still awaited");
    f.fireTimers();
    assert.equal(f.controller.usesEditorDefault(), true, "the Chat view opens the tab, not the sidebar chat");
    await f.controller.moveToSidebar();
    assert.equal(f.controller.usesEditorDefault(), false, "an explicit move to the sidebar wins");
    f.controller.dispose();
  });

  it("closing the tab keeps the sidebar for this window only; the default decides in the next one", async () => {
    const f = fakeLocation(undefined, { defaultLocation: "editor" });
    f.controller.start();
    await f.controller.reveal();
    f.surfaces[0]!.panel.dispose();
    assert.equal(f.controller.location(), "sidebar");
    assert.equal(f.controller.usesEditorDefault(), false, "the Chat view does not reopen the tab");
    await f.controller.reveal();
    assert.equal(f.surfaces.length, 1);
    assert.ok(f.calls.includes("focus"), "revealing shows the sidebar");
    assert.equal(f.values.get(CHAT_LOCATION_STATE_KEY), undefined, "nothing is remembered");
    await f.controller.openInEditor();
    assert.equal(f.controller.location(), "editor", "opening the tab again ends the exception");
    await f.controller.moveToSidebar();
    assert.equal(f.values.get(CHAT_LOCATION_STATE_KEY), "sidebar", "an explicit move is remembered");
    f.controller.dispose();
  });

  it("the tab is retired before the key flips, so a racing sidebar resolve gets the chat", async () => {
    const tabAtFlip: boolean[] = [];
    const f = fakeLocation(undefined, {
      setContext: (_k, on) => { if (!on) tabAtFlip.push(f.controller.hasTab()); },
    });
    await f.controller.openInEditor();
    await f.controller.moveToSidebar();
    assert.deepEqual(tabAtFlip, [false]);
  });

  it("a rejected setContext is logged, never thrown", async () => {
    const f = fakeLocation(undefined, { setContext: () => Promise.reject(new Error("nope")) });
    await f.controller.openInEditor();
    assert.ok(f.recording.entries.some((e) => e.level === "warn" && /nope/.test(e.line)));
  });
});

describe("package.json: chat location contributions", () => {
  const pkg = JSON.parse(readFileSync(path.join(__dirname, "..", "..", "package.json"), "utf8")) as {
    activationEvents?: string[];
    contributes: {
      commands: { command: string; title: string; icon?: string }[];
      views: Record<string, { id: string; when?: string }[]>;
      menus: Record<string, { command: string; when?: string; group?: string }[]>;
      configuration: {
        properties: Record<string, { type?: string; enum?: string[]; default?: unknown; markdownDescription?: string }>;
      };
    };
  };

  it("contributes both commands with codicons and the matching titles", () => {
    const byId = new Map(pkg.contributes.commands.map((c) => [c.command, c]));
    assert.equal(byId.get("schaltpult.openChatInEditor")?.title, "Schaltpult: Open Chat in Editor");
    assert.equal(byId.get("schaltpult.moveChatToSidebar")?.title, "Schaltpult: Move Chat to Sidebar");
    for (const id of ["schaltpult.openChatInEditor", "schaltpult.moveChatToSidebar"]) {
      assert.match(byId.get(id)?.icon ?? "", /^\$\([a-z-]+\)$/);
    }
  });

  it("places the buttons: chat view title and editor title, navigation group", () => {
    const open = pkg.contributes.menus["view/title"]!.find((m) => m.command === "schaltpult.openChatInEditor");
    assert.equal(open?.when, "view == schaltpult.chat.view");
    assert.equal(open?.group, "navigation");
    const move = pkg.contributes.menus["editor/title"]!.find((m) => m.command === "schaltpult.moveChatToSidebar");
    assert.equal(move?.when, `activeWebviewPanelId == '${CHAT_PANEL_VIEW_TYPE}'`);
    assert.equal(move?.group, "navigation");
  });

  it("offers only the applicable command in the palette", () => {
    const palette = pkg.contributes.menus["commandPalette"]!;
    assert.equal(palette.find((m) => m.command === "schaltpult.openChatInEditor")?.when, `!${CHAT_IN_EDITOR_CONTEXT_KEY}`);
    assert.equal(palette.find((m) => m.command === "schaltpult.moveChatToSidebar")?.when, CHAT_IN_EDITOR_CONTEXT_KEY);
  });

  it("hides the sidebar chat view behind the context key and activates on the tab's view type", () => {
    const chat = pkg.contributes.views.schaltpult!.find((v) => v.id === "schaltpult.chat.view");
    assert.equal(chat?.when, `!${CHAT_IN_EDITOR_CONTEXT_KEY}`);
    assert.ok(pkg.contributes.views.schaltpult!.some((v) => v.id === "schaltpult-sessions"), "Agents stays");
    assert.ok(pkg.contributes.views.schaltpult!.some((v) => v.id === "schaltpult.overview.view"), "Running agents stays");
    assert.deepEqual(pkg.activationEvents, [`onWebviewPanel:${CHAT_PANEL_VIEW_TYPE}`]);
  });

  it("contributes the default chat location setting with sidebar and editor", () => {
    const setting = pkg.contributes.configuration.properties["schaltpult.defaultChatLocation"];
    assert.equal(setting?.type, "string");
    assert.deepEqual(setting?.enum, ["sidebar", "editor"]);
    assert.equal(setting?.default, "sidebar");
    assert.match(setting?.markdownDescription ?? "", /default/i);
  });
});
