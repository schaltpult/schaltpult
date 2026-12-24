// 47-07 (NAV-04/NAV-05): the renderer-owned navigation guard and the pure
// launcher/search state that the browser shell wires. Anything testable without
// a live socket stays here; real Chromium behaviour is plan 09's evidence.

import assert from "node:assert/strict";
import {
  captureLauncherPrefill,
  chooseLauncherAgent,
  createLauncherState,
  launcherCanStart,
  launcherMode,
  launcherReturnSurface,
  withLauncherCatalog,
} from "../src/webapp/launcherState.js";
import { createNavigation } from "../src/client/navigation.js";
import { minimalContext, type Element } from "./support/fakeDom.js";
import { createShellFixture } from "./support/shellFixture.js";

type ShellLike = {
  regions: {
    chatMount: Element;
    chatEmpty: Element;
    launcher: Element;
    agents: Element;
    running: Element;
    chat: Element;
    runningSearch: Element;
    searchRow: Element;
    searchInput: Element;
    searchResults: Element;
    searchStatus: Element;
  };
  setSelection(selection: { t: "conversation"; chatId: string } | { t: "none" } | undefined, title?: string): void;
  showSurface(surface: "launcher" | "empty" | "chat"): void;
  setStatus(text: string, kind?: string): void;
  setDisplay(state: "live" | "empty" | "launcher" | "consent" | "stopped" | "loading"): void;
  dispose(): void;
};

const createShell = (): { ctx: ReturnType<typeof minimalContext>; shell: ShellLike } => createShellFixture<ShellLike>();

const byId = (root: Element, id: string): Element | undefined => root.find((node) => node.id === id);

describe("navigation guard", () => {
  it("honours the host's initial focus when nothing was requested", () => {
    const navigation = createNavigation();
    assert.equal(navigation.requestedChatId(), undefined);
    assert.equal(navigation.accepts("first"), true);
    assert.equal(navigation.settle("first"), false);
  });

  it("drops a completion for a superseded selection", () => {
    const navigation = createNavigation();
    navigation.request("older");
    const newer = navigation.request("newer");
    assert.equal(newer.epoch, 2);
    assert.equal(navigation.accepts("older"), false);
    assert.equal(navigation.settle("older"), false);
    assert.equal(navigation.accepts("newer"), true);
    assert.equal(navigation.settle("newer"), true);
    assert.equal(navigation.requestedChatId(), undefined);
  });

  it("releases the request when the host chooses the target", () => {
    const navigation = createNavigation();
    navigation.request("stale");
    navigation.release();
    assert.equal(navigation.requestedChatId(), undefined);
    assert.equal(navigation.accepts("host-pick"), true);
  });
});

describe("launcher prefill", () => {
  const cards = [
    { chatId: "old", agentKey: "demo-agent", directoryFull: "/work/old" },
    { chatId: "recent", agentKey: "smoke", directoryFull: "/work/recent" },
  ];

  it("prefills from the selected card", () => {
    const prefill = captureLauncherPrefill({
      cards,
      selection: { t: "conversation", chatId: "old" },
      canonicalDir: "/work/project",
    });
    assert.deepEqual(prefill, { agentKey: "demo-agent", directory: "/work/old", sourceChatId: "old" });
  });

  it("falls back to the most recent root in stable creation order", () => {
    const prefill = captureLauncherPrefill({ cards, selection: { t: "none" }, canonicalDir: "/work/project" });
    assert.deepEqual(prefill, { agentKey: "smoke", directory: "/work/recent", sourceChatId: "recent" });
  });

  it("falls back to the bound project's canonical directory with no roots", () => {
    const prefill = captureLauncherPrefill({ cards: [], selection: { t: "none" }, canonicalDir: "/work/project" });
    assert.deepEqual(prefill, { agentKey: "", directory: "/work/project" });
  });

  it("keeps the captured prefill immutable across later catalog and snapshot facts", () => {
    const state = createLauncherState(
      { agentKey: "demo-agent", directory: "/work/old", sourceChatId: "old" },
      true,
    );
    const catalogued = withLauncherCatalog(state, [
      { agentKey: "smoke", displayName: "Smoke" },
      { agentKey: "demo-agent", displayName: "Demo Agent" },
    ]);
    assert.equal(catalogued.agentKey, "demo-agent");
    assert.equal(catalogued.directory, "/work/old");
    assert.equal(catalogued.sourceChatId, "old");
    // The original state is untouched (immutable updates).
    assert.equal(state.catalog.length, 0);
    assert.equal(state.agentKey, "demo-agent");
  });

  it("preselects the first entry when the captured agent no longer exists", () => {
    const state = withLauncherCatalog(createLauncherState({ agentKey: "gone", directory: "/work" }, true), [
      { agentKey: "smoke", displayName: "Smoke" },
    ]);
    assert.equal(state.agentKey, "smoke");
  });

  it("only accepts a known agent as the pending choice", () => {
    const state = withLauncherCatalog(createLauncherState({ agentKey: "", directory: "/work" }, true), [
      { agentKey: "smoke", displayName: "Smoke" },
    ]);
    assert.equal(chooseLauncherAgent(state, "unknown"), state);
    assert.equal(chooseLauncherAgent(state, "smoke").agentKey, "smoke");
  });
});

describe("launcher modes", () => {
  const ready = withLauncherCatalog(
    createLauncherState({ agentKey: "demo-agent", directory: "/work/old", sourceChatId: "old" }, true),
    [{ agentKey: "demo-agent", displayName: "Demo Agent" }],
  );

  it("is ready, startable and returns to the prior chat", () => {
    assert.equal(launcherMode(ready), "ready");
    assert.equal(launcherCanStart(ready), true);
    assert.equal(launcherReturnSurface(ready, true), "chat");
    assert.equal(launcherReturnSurface(ready, false), "empty");
  });

  it("shows the configure state with zero agents and refuses to start", () => {
    const zero = createLauncherState({ agentKey: "", directory: "/work" }, true);
    assert.equal(launcherMode(zero), "zero-agents");
    assert.equal(launcherCanStart(zero), false);
  });

  it("shows the explicit directory-unavailable state and refuses to start", () => {
    const unavailable = withLauncherCatalog(
      createLauncherState({ agentKey: "demo-agent", directory: "/gone" }, false),
      [{ agentKey: "demo-agent", displayName: "Demo Agent" }],
    );
    assert.equal(launcherMode(unavailable), "directory-unavailable");
    assert.equal(launcherCanStart(unavailable), false);
  });

  it("refuses to start with an empty resolved directory", () => {
    const empty = withLauncherCatalog(createLauncherState({ agentKey: "demo-agent", directory: "" }, true), [
      { agentKey: "demo-agent", displayName: "Demo Agent" },
    ]);
    assert.equal(launcherCanStart(empty), false);
  });
});

describe("shell selection surface", () => {
  it("updates the chat title and shows the scoped stop control", () => {
    const { ctx, shell } = createShell();
    const title = byId(ctx.root, "chat-region-title");
    const stop = byId(ctx.root, "stop-chat");
    assert.ok(title && stop);
    assert.equal(stop.hidden, true);

    shell.setSelection({ t: "conversation", chatId: "chat-1" }, "Fix the parser");
    assert.equal(title.textContent, "Fix the parser");
    assert.equal(stop.hidden, false);

    shell.setSelection({ t: "none" });
    assert.equal(title.textContent, "Chat");
    assert.equal(stop.hidden, true);
  });
});

describe("shell display state (48-16)", () => {
  it("starts in loading and writes the one display state onto #chat-region", () => {
    const { shell } = createShell();
    const chat = shell.regions.chat;
    // A fresh frame has presented nothing; the ack predicate must never read
    // an absent or inherited value as live.
    assert.equal(chat.dataset.display, "loading");

    shell.setDisplay("live");
    assert.equal(chat.dataset.display, "live");
    assert.equal(chat.dataset.region, "chat");
    assert.equal(chat.id, "chat-region");
  });
});
