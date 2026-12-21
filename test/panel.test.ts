// Panel contract tests (G-01-2): the containment contract for long
// unbreakable stderr/crash tokens lives in the served shell styles, so the
// tests pin it at the seam that ships it (PANEL_STYLES).

import { noopLog } from "../src/util/log.js";
import assert from "node:assert/strict";
import { renderer, textOf, type Element } from "./support/fakeDom.js";
import { createChatRegistry } from "../src/chat/chatRegistry.js";
import { fixturePanelService } from "./support/chatServiceFixture.js";
import { createViewStateTracker } from "../src/wire/viewStateTracker.js";
import { ALLOWED_COMMANDS, validatePanelIntent, type PanelHostState } from "../src/wire/intentValidator.js";

// --- Compiled-panel harness for the D-12 catalog invalidation cases (AGT-06).
// Minimal mirror of the panelIntentSecurity loader: a vscode stub via
// Module._load, a mutable catalog, and the returned panel handle.
function loadPanelWithMutableCatalog(): {
  posts: Record<string, unknown>[];
  setCatalog(names: string[]): void;
  onAgentsConfigChanged(): void;
  receive(msg: Record<string, unknown>): Promise<void>;
} {
  const posts: Record<string, unknown>[] = [];
  let entries: {
    name: string;
    agentDefinition: { command: string; args?: string[] };
  }[] = [{ name: "demo-agent", agentDefinition: { command: "demo-agent", args: ["--acp"] } }];
  let receive: (raw: unknown) => void = () => {};
  const webview = {
    options: undefined,
    html: "",
    asWebviewUri: () => ({ toString: () => "" }),
    postMessage: async (m: Record<string, unknown>) => {
      posts.push(m);
      return true;
    },
    onDidReceiveMessage: (cb: (raw: unknown) => void) => {
      receive = cb;
      return { dispose: () => undefined };
    },
  };
  const providers = new Map<string, { resolveWebviewView(v: unknown): void }>();
  const vscodeApi = {
  EventEmitter: class { event = () => ({ dispose: () => undefined }); fire() {} dispose() {} },
    Uri: { joinPath: () => ({ toString: () => "" }) },
    window: {
      createTreeView: () => ({ dispose: () => undefined, reveal: () => undefined, onDidCollapseElement: () => ({ dispose: () => undefined }), onDidExpandElement: () => ({ dispose: () => undefined }) }),
      registerWebviewPanelSerializer: () => ({ dispose: () => undefined }),
      registerWebviewViewProvider: (
        id: string,
        p: { resolveWebviewView(v: unknown): void },
      ) => {
        providers.set(id, p);
        return { dispose: () => undefined };
      },
    },
    commands: {
      registerCommand: () => ({ dispose: () => undefined }),
      executeCommand: async () => undefined,
    },
  };
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const Module = require("node:module") as {
    _load: (...args: unknown[]) => unknown;
  };
  const origLoad = Module._load;
  Module._load = function (this: unknown, request: string, ...rest: unknown[]) {
    if (request === "vscode") return vscodeApi;
    return origLoad.apply(this, [request, ...rest]);
  } as typeof Module._load;
  let handle: { onAgentsConfigChanged(): void } | undefined;
  try {
    const panelPath = require.resolve("../src/vscode/panel.js");
    delete require.cache[panelPath as keyof typeof require.cache];
    const panelSurfacePath = require.resolve("../src/vscode/panelSurface.js");
    delete require.cache[panelSurfacePath as keyof typeof require.cache];
    const panelCommandsPath = require.resolve("../src/vscode/panelCommands.js");
    delete require.cache[panelCommandsPath as keyof typeof require.cache];
    const panelModule = require(panelPath);
    handle = panelModule.createPanel(
      {
        subscriptions: [] as unknown[],
        extensionUri: {},
        workspaceState: new Map(),
      },
      {
        registry: {
          all: () => [],
          get: () => undefined,
          focus: () => undefined,
          focused: () => undefined,
          register: () => {
            throw new Error("not used");
          },
          close: async () => {},
          onChatsChange: () => () => undefined,
          shutdownAll: async () => {},
        },
        ...fixturePanelService({
          registry: { all: () => [], get: () => undefined, onChatsChange: () => () => undefined, register: () => { throw new Error("not used"); } } as never,
          catalog: () => entries,
          consent: { has: () => true, grant: () => {}, flush: () => Promise.resolve() },
          resolveCwd: async () => ({ dir: "/w" }),
          createHostDeps: (() => ({})) as never,
          log: noopLog,
        }),
        catalog: () => entries,
        consent: { has: () => true, grant: () => {}, flush: () => Promise.resolve() },
        setTurnInProgress: () => {},
        confirm: { confirm: async () => false },
        log: noopLog,
      },
    );
  } finally {
    Module._load = origLoad;
  }
  const provider = providers.get("schaltpult.chat.view")!;
  provider.resolveWebviewView({
    webview,
    onDidDispose: () => ({ dispose: () => undefined }),
    onDidChangeVisibility: () => ({ dispose: () => undefined }),
  });
  const flush = () => new Promise((r) => setTimeout(r, 0));
  return {
    posts,
    setCatalog: (names) => {
      entries = names.map((n) => ({
        name: n,
        agentDefinition: { command: n, args: [] },
      }));
    },
    onAgentsConfigChanged: () => handle?.onAgentsConfigChanged(),
    receive: async (msg) => {
      receive(msg);
      await flush();
      await flush();
    },
  };
}

describe("panel", () => {

  it("accepts the webview/ready readiness ping in the inbound allow-list (G-01-5)", () => {
    assert.ok(ALLOWED_COMMANDS.has("webview/ready"));
  });

  it("allow-lists the close/draft intents (D-03; chat/close left with the strip, 06.3-09)", () => {
    for (const command of [
      "chat/close-stop",
      "chat/close-keep",
      "chat/draft",
    ]) {
      assert.ok(
        ALLOWED_COMMANDS.has(command),
        `${command} must be allow-listed`,
      );
    }
  });

  it("allow-lists the auth card intents (D-06/D-07)", () => {
    assert.ok(ALLOWED_COMMANDS.has("chat/auth-pick"));
    assert.ok(ALLOWED_COMMANDS.has("chat/auth-cancel"));
  });

  describe("auth intent validation (D-06/D-07, T-2-15)", () => {
    const waiting = {
      view: "show-chat",
      chatId: "a",
      live: true,
      crashed: false,
      openChatIds: ["a"],
      pendingCloseChatId: undefined,
      authFlow: { chatId: "a", state: "waiting-pick", methodIds: ["m1", "m2"] },
    } as unknown as PanelHostState;

    it("chat/auth-pick accepts an advertised methodId on the owning waiting chat", () => {
      assert.ok(
        validatePanelIntent(
          { command: "chat/auth-pick", chatId: "a", methodId: "m2" },
          waiting,
        ).accepted,
      );
    });

    it("chat/auth-pick rejects an unadvertised methodId (T-2-15 host validation)", () => {
      const verdict = validatePanelIntent(
        { command: "chat/auth-pick", chatId: "a", methodId: "evil" },
        waiting,
      );
      assert.ok(!verdict.accepted);
    });

    it("chat/auth-pick rejects wrong/unknown chatIds, non-string methodIds, and non-waiting flows", () => {
      assert.ok(
        !validatePanelIntent(
          { command: "chat/auth-pick", chatId: "b", methodId: "m1" },
          waiting,
        ).accepted,
      );
      assert.ok(
        !validatePanelIntent(
          { command: "chat/auth-pick", chatId: "a", methodId: 42 },
          waiting,
        ).accepted,
      );
      const running = {
        ...waiting,
        authFlow: { chatId: "a", state: "agent-running", methodIds: ["m1"] },
      } as unknown as PanelHostState;
      assert.ok(
        !validatePanelIntent(
          { command: "chat/auth-pick", chatId: "a", methodId: "m1" },
          running,
        ).accepted,
        "picking is only valid while the card waits for a pick",
      );
      const noFlow = {
        ...waiting,
        authFlow: undefined,
      } as unknown as PanelHostState;
      assert.ok(
        !validatePanelIntent(
          { command: "chat/auth-pick", chatId: "a", methodId: "m1" },
          noFlow,
        ).accepted,
      );
    });

    it("chat/auth-pick is rejected outside the chat view", () => {
      const welcome = {
        ...waiting,
        view: "welcome",
        chatId: "",
      } as unknown as PanelHostState;
      assert.ok(
        !validatePanelIntent(
          { command: "chat/auth-pick", chatId: "a", methodId: "m1" },
          welcome,
        ).accepted,
      );
    });

    it("chat/auth-cancel accepts the owning chat with an active flow in any state", () => {
      for (const state of [
        "waiting-pick",
        "agent-running",
        "terminal-waiting",
      ]) {
        const s = {
          ...waiting,
          authFlow: { chatId: "a", state, methodIds: ["m1"] },
        } as unknown as PanelHostState;
        assert.ok(
          validatePanelIntent({ command: "chat/auth-cancel", chatId: "a" }, s)
            .accepted,
          state,
        );
      }
    });

    it("chat/auth-cancel rejects foreign chatIds and flows that do not exist", () => {
      assert.ok(
        !validatePanelIntent(
          { command: "chat/auth-cancel", chatId: "b" },
          waiting,
        ).accepted,
      );
      const noFlow = {
        ...waiting,
        authFlow: undefined,
      } as unknown as PanelHostState;
      assert.ok(
        !validatePanelIntent(
          { command: "chat/auth-cancel", chatId: "a" },
          noFlow,
        ).accepted,
      );
    });
  });

  // 46-03: the additive browser states and the failed-method retry gate.
  describe("auth intent validation: browser states (46-03)", () => {
    const base = {
      view: "show-chat",
      chatId: "a",
      live: true,
      crashed: false,
      openChatIds: ["a"],
      pendingCloseChatId: undefined,
    } as unknown as PanelHostState;

    it("accepts a pick from an auth-failed agent method and keeps the id allowlist", () => {
      const state = {
        ...base,
        authFlow: { chatId: "a", state: "auth-failed", methodIds: ["m1"] },
      } as unknown as PanelHostState;
      assert.ok(validatePanelIntent({ command: "chat/auth-pick", chatId: "a", methodId: "m1" }, state).accepted);
      assert.ok(!validatePanelIntent({ command: "chat/auth-pick", chatId: "a", methodId: "terminal-1" }, state).accepted);
    });

    it("accepts manual-waiting and dismissed projections without widening the pick gate", () => {
      for (const flowState of ["manual-waiting", "dismissed"]) {
        const state = {
          ...base,
          authFlow: { chatId: "a", state: flowState, methodIds: ["m1"] },
        } as unknown as PanelHostState;
        assert.ok(
          validatePanelIntent({ command: "chat/auth-cancel", chatId: "a" }, state).accepted,
          `${flowState}: cancel stays available`,
        );
        assert.ok(
          !validatePanelIntent({ command: "chat/auth-pick", chatId: "a", methodId: "m1" }, state).accepted,
          `${flowState}: picking is not offered`,
        );
      }
    });
  });

  describe("close/draft intent validation (T-2-04)", () => {
    const welcome = {
      view: "welcome",
      chatId: "",
      live: false,
      crashed: false,
      openChatIds: ["a", "b"],
      pendingCloseChatId: undefined,
    } as unknown as PanelHostState;

    it("close-stop/close-keep require the pending confirmation to name the same chat", () => {
      const pending = {
        ...welcome,
        pendingCloseChatId: "a",
      } as unknown as PanelHostState;
      assert.ok(
        validatePanelIntent(
          { command: "chat/close-stop", chatId: "a" },
          pending,
        ).accepted,
      );
      assert.ok(
        validatePanelIntent(
          { command: "chat/close-keep", chatId: "a" },
          pending,
        ).accepted,
      );
      assert.ok(
        !validatePanelIntent(
          { command: "chat/close-stop", chatId: "b" },
          pending,
        ).accepted,
      );
      assert.ok(
        !validatePanelIntent(
          { command: "chat/close-keep", chatId: "a" },
          welcome,
        ).accepted,
        "no pending confirmation → forged answer is rejected",
      );
    });

    it("chat/draft validates only on the chat view with the owning chatId and string text", () => {
      const show: PanelHostState = {
        ...welcome,
        view: "show-chat",
        chatId: "a",
        live: true,
      };
      assert.ok(
        validatePanelIntent(
          { command: "chat/draft", chatId: "a", text: "hi" },
          show,
        ).accepted,
      );
      assert.ok(
        !validatePanelIntent(
          { command: "chat/draft", chatId: "a", text: 7 },
          show,
        ).accepted,
      );
      assert.ok(
        !validatePanelIntent(
          { command: "chat/draft", chatId: "a", text: "x".repeat(100_001) },
          show,
        ).accepted,
      );
      assert.ok(
        !validatePanelIntent(
          { command: "chat/draft", chatId: "b", text: "hi" },
          show,
        ).accepted,
      );
      assert.ok(
        !validatePanelIntent(
          { command: "chat/draft", chatId: "a", text: "hi" },
          welcome,
        ).accepted,
      );
    });
  });

  it("view-state tracker: replay() returns the last tracked view message, once per ready ping, without duplication or omission", () => {
    const tracker = createViewStateTracker();
    const showChat = {
      t: "view",
      view: "show-chat",
      chatId: "chat-x",
      cwd: "/tmp",
    } as const;
    tracker.track(showChat);
    // Two ready pings → two replays, each returning the same view exactly once.
    assert.deepStrictEqual(tracker.replay(), showChat);
    assert.deepStrictEqual(tracker.replay(), showChat);
  });

  it("view-state tracker: replays show-chat with same chatId/cwd once tracked; empty tracker replays welcome", () => {
    const empty = createViewStateTracker();
    const initial = empty.replay();
    assert.ok(initial.t === "view" && initial.view === "welcome");

    const tracker = createViewStateTracker();
    tracker.track({ t: "view", view: "welcome", catalog: [] });
    tracker.track({ t: "op", chatId: "c", rev: 1, op: { kind: "append" } });
    tracker.track({
      t: "view",
      view: "show-chat",
      chatId: "chat-9",
      cwd: "/w",
    });
    const replayed = tracker.replay();
    assert.strictEqual(replayed.t, "view");
    if (replayed.t === "view" && replayed.view === "show-chat") {
      assert.strictEqual(replayed.chatId, "chat-9");
      assert.strictEqual(replayed.cwd, "/w");
    }
  });

  describe("catalog invalidation on schaltpult.agents change (AGT-06, D-12)", () => {

    it("the tracked welcome snapshot is refreshed: a later webview reload replays the new catalog, not the stale one", async () => {
      const h = loadPanelWithMutableCatalog();
      await h.receive({ command: "webview/ready" });
      const stale = h.posts.filter((p) => p.t !== "messages").at(-1) as { catalog?: { name: string }[] };
      assert.deepEqual(
        stale.catalog!.map((e) => e.name),
        ["demo-agent"],
        "pre-change replay shows the old catalog",
      );
      h.setCatalog(["demo-agent", "hand-added"]);
      h.onAgentsConfigChanged();
      await h.receive({ command: "webview/ready" });
      const replayed = h.posts.filter((p) => p.t !== "messages").at(-1) as {
        t?: string;
        view?: string;
        catalog?: { name: string }[];
      };
      assert.equal(replayed.t, "view");
      assert.equal(replayed.view, "welcome");
      assert.deepEqual(
        replayed.catalog!.map((e) => e.name),
        ["demo-agent", "hand-added"],
        "reload after the push shows the fresh catalog — no staleness window",
      );
    });
  });
});

describe("load overlay (06-02, HIST-08)", () => {
  const overlayOf = (r: ReturnType<typeof renderer>): Element | undefined =>
    r.root.find((el) => el.dataset.role === "load-overlay");

  it("renders the overlay with verbatim copy, status role and Cancel Load; composer disabled while up", () => {
    const r = renderer();
    r.receive({ t: "load/overlay", chatId: "c", up: true, label: "My session · ws" });
    const overlay = overlayOf(r);
    assert.ok(overlay, "overlay mounted");
    assert.strictEqual(overlay.getAttribute("role"), "status");
    assert.strictEqual(overlay.getAttribute("aria-live"), "polite");
    assert.ok(textOf(overlay).includes("Loading session…"), "600-weight line verbatim");
    assert.ok(textOf(overlay).includes("My session · ws"), "11px sub-line carries the host label");
    const cancel = overlay.find((el) => el.tag === "button")!;
    assert.strictEqual(textOf(cancel), "Cancel Load");
    assert.strictEqual(r.root.querySelector("[data-role=\"composer-input\"]")!.disabled, true, "composer disabled while up");
    assert.strictEqual(r.root.querySelector("[data-role=\"composer-btn\"]")!.disabled, true);
  });

  it("overlay lift removes the scrim, re-enables the composer and returns focus to it", () => {
    const r = renderer();
    r.receive({ t: "load/overlay", chatId: "c", up: true, label: "x" });
    r.receive({ t: "load/overlay", chatId: "c", up: false });
    assert.strictEqual(overlayOf(r), undefined, "scrim removed");
    assert.strictEqual(r.root.querySelector("[data-role=\"composer-input\"]")!.disabled, false);
    assert.strictEqual(r.document.activeElement, r.root.querySelector("[data-role=\"composer-input\"]"), "focus returns to the composer");
  });

  it("focus moves to Cancel Load when the overlay appears", () => {
    const r = renderer();
    r.receive({ t: "load/overlay", chatId: "c", up: true, label: "x" });
    const cancel = overlayOf(r)!.find((el) => el.tag === "button")!;
    assert.strictEqual(r.document.activeElement, cancel);
  });

  it("Cancel Load posts the allow-listed host-validated intent", () => {
    const r = renderer();
    r.receive({ t: "load/overlay", chatId: "c", up: true, label: "x" });
    overlayOf(r)!.find((el) => el.tag === "button")!.click();
    const posted = r.sent.find((m) => (m as { command?: string }).command === "chat/cancel-load") as {
      command?: string;
      chatId?: string;
    };
    assert.ok(posted, "cancel intent posted");
    assert.strictEqual(posted.command, "chat/cancel-load");
    assert.strictEqual(posted.chatId, "c");
  });

  it("Escape over the overlay cancels the load, never the turn (CROSS-03)", () => {
    const r = renderer();
    r.receive({ t: "load/overlay", chatId: "c", up: true, label: "x" });
    const input = r.root.querySelector("[data-role=\"composer-input\"]")!;
    const prevented = input.dispatch("keydown", { key: "Escape" });
    assert.ok(prevented, "Escape consumed");
    assert.ok(input.stoppedPropagation, "never reaches the turn-cancellation floor");
    assert.ok(r.sent.some((m) => (m as { command?: string }).command === "chat/cancel-load"));
  });

  it("a show-chat snapshot envelope with loadInProgress reconstructs the overlay (reload-safe)", () => {
    const r = renderer();
    r.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/ws", loadInProgress: true, loadLabel: "L" });
    assert.ok(overlayOf(r), "overlay reconstructed from the snapshot envelope");
    assert.ok(textOf(overlayOf(r)!).includes("Loading session…"));
  });

  it("the resume notice renders both copy lines as the first timeline row", () => {
    const r = renderer();
    r.receive({
      t: "snapshot", chatId: "c", rev: 1,
      items: [{
        type: "notice", id: "notice-1", tone: "warning",
        text: "⚠ Earlier messages unavailable",
        subLine: "This session resumed without a transcript. The agent still has the context.",
      }],
    });
    const first = r.rows()[0]!;
    assert.ok(first.className.includes("tone-warning"));
    assert.ok(textOf(first).includes("⚠ Earlier messages unavailable"));
    assert.ok(textOf(first).includes("This session resumed without a transcript. The agent still has the context."));
  });

  it("chat/cancel-load is allow-listed and validated against the host-owned loading chat", () => {
    assert.ok(ALLOWED_COMMANDS.has("chat/cancel-load"));
    const loading: PanelHostState = {
      view: "show-chat", chatId: "a", live: true, crashed: false,
      openChatIds: ["a"], pendingCloseChatId: undefined,
      loadInProgressChatId: "a",
    } as unknown as PanelHostState;
    assert.ok(validatePanelIntent({ command: "chat/cancel-load", chatId: "a" }, loading).accepted);
    const notLoading = { ...loading, loadInProgressChatId: undefined } as PanelHostState;
    assert.ok(!validatePanelIntent({ command: "chat/cancel-load", chatId: "a" }, notLoading).accepted);
    assert.ok(!validatePanelIntent({ command: "chat/cancel-load", chatId: "b" }, loading).accepted);
    const welcome = { ...loading, view: "welcome", chatId: "" } as PanelHostState;
    assert.ok(!validatePanelIntent({ command: "chat/cancel-load", chatId: "a" }, welcome).accepted);
  });
});

// --- U01/B12: auth card reveal copy, return navigation, setup-failed retry --

describe("auth card reveal and return (U01/B12)", () => {
  const authCard = (r: ReturnType<typeof renderer>): Element | undefined =>
    r.root.find((el) => el.dataset.role === "auth-card");

  it("terminal-waiting card carries the approved Waiting copy, Cancel sign-in and Return to chat", () => {
    const r = renderer();
    r.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/ws", bannerTitle: "T" });
    r.receive({
      t: "auth", chatId: "c", state: "terminal-waiting",
      methods: [{ id: "m1", name: "Terminal login", type: "terminal" }],
    });
    const card = authCard(r)!;
    assert.ok(card, "card mounted");
    assert.ok(textOf(card).includes("Waiting for sign-in in the terminal…"), "approved waiting copy");
    const buttons = card.querySelectorAll("button");
    const labels = buttons.map((b) => textOf(b));
    assert.ok(labels.includes("Cancel sign-in"), "Cancel sign-in label");
    const back = buttons.find((b) => textOf(b) === "Return to chat")!;
    assert.ok(back, "Return to chat action present");
    back.click();
    const posted = r.sent.find((m) => (m as { command?: string }).command === "chat/auth-return") as {
      command?: string;
      chatId?: string;
    };
    assert.ok(posted, "return intent posted");
    assert.strictEqual(posted.chatId, "c");
  });

  it("setup-failed card offers Retry sign-in and Cancel sign-in with the approved failure copy", () => {
    const r = renderer();
    r.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/ws", bannerTitle: "T" });
    r.receive({
      t: "auth", chatId: "c", state: "setup-failed",
      methods: [{ id: "m1", name: "Terminal login", type: "terminal" }],
    });
    const card = authCard(r)!;
    assert.ok(textOf(card).includes("Could not start sign-in. Retry sign-in or cancel."));
    const retry = card.querySelectorAll("button").find((b) => textOf(b) === "Retry sign-in")!;
    assert.ok(retry, "single-method retry action");
    retry.click();
    assert.ok(r.sent.some((m) =>
      (m as { command?: string; methodId?: string }).command === "chat/auth-pick" &&
      (m as { methodId?: string }).methodId === "m1"));
    const cancel = card.querySelectorAll("button").find((b) => textOf(b) === "Cancel sign-in")!;
    cancel.click();
    assert.ok(r.sent.some((m) => (m as { command?: string }).command === "chat/auth-cancel"));
  });

  it("chat/auth-return is allow-listed and validated against the owning flow", () => {
    assert.ok(ALLOWED_COMMANDS.has("chat/auth-return"));
    const base: PanelHostState = {
      view: "show-chat", chatId: "a", live: true, crashed: false,
      openChatIds: ["a"], pendingCloseChatId: undefined,
      authFlow: { chatId: "a", state: "terminal-waiting", methodIds: ["m1"] },
    } as unknown as PanelHostState;
    assert.ok(validatePanelIntent({ command: "chat/auth-return", chatId: "a" }, base).accepted);
    assert.ok(!validatePanelIntent({ command: "chat/auth-return", chatId: "b" }, base).accepted);
    assert.ok(!validatePanelIntent({ command: "chat/auth-return", chatId: "a" }, { ...base, authFlow: undefined } as PanelHostState).accepted);
    assert.ok(!validatePanelIntent(
      { command: "chat/auth-return", chatId: "a" },
      { ...base, view: "welcome", chatId: "" } as PanelHostState,
    ).accepted);
  });

  it("chat/auth-pick is accepted for a setup-failed flow (B12 retry)", () => {
    const state: PanelHostState = {
      view: "show-chat", chatId: "a", live: true, crashed: false,
      openChatIds: ["a"], pendingCloseChatId: undefined,
      authFlow: { chatId: "a", state: "setup-failed", methodIds: ["m1"] },
    } as unknown as PanelHostState;
    assert.ok(validatePanelIntent({ command: "chat/auth-pick", chatId: "a", methodId: "m1" }, state).accepted);
    assert.ok(!validatePanelIntent({ command: "chat/auth-pick", chatId: "a", methodId: "nope" }, state).accepted);
  });
});

describe("panel auth-return navigation (U01)", () => {
  function loadPanelWithAuth() {
    const posts: Record<string, unknown>[] = [];
    const revealed: string[] = [];
    let receive: (raw: unknown) => void = () => {};
    const webview = {
      options: undefined,
      html: "",
      asWebviewUri: () => ({ toString: () => "" }),
      postMessage: async (m: Record<string, unknown>) => {
        posts.push(m);
        return true;
      },
      onDidReceiveMessage: (cb: (raw: unknown) => void) => {
        receive = cb;
        return { dispose: () => undefined };
      },
    };
    const providers = new Map<string, { resolveWebviewView(v: unknown): void }>();
    const vscodeApi = {
      EventEmitter: class { event = () => ({ dispose: () => undefined }); fire() {} dispose() {} },
      Uri: { joinPath: () => ({ toString: () => "" }) },
      window: {
        createTreeView: () => ({ dispose: () => undefined, reveal: () => undefined, onDidCollapseElement: () => ({ dispose: () => undefined }), onDidExpandElement: () => ({ dispose: () => undefined }) }),
        registerWebviewPanelSerializer: () => ({ dispose: () => undefined }),
        registerWebviewViewProvider: (id: string, p: { resolveWebviewView(v: unknown): void }) => {
          providers.set(id, p);
          return { dispose: () => undefined };
        },
      },
      commands: {
        registerCommand: () => ({ dispose: () => undefined }),
        executeCommand: async () => undefined,
      },
    };
    // Real registry with provisional aggregates — the same inert pattern as
    // the auth retirement regression fixture (no process, no connection).
    const registry = createChatRegistry(() => undefined);
    const registerChat = (id: string) => {
      registry.register({
        chatId: id, agentName: "test", cwd: "/ws", agentDefinition: { command: "test" },
        deps: {
          emit: () => {}, onStateChange: () => {}, log: noopLog, isAuthIntent: () => true,
            isAuthRequired: () => true,
          spawnAgent: () => { throw new Error("unexpected spawn"); },
          createConnection: () => { throw new Error("unexpected connection"); },
          initialize: async () => { throw new Error("unexpected initialize"); },
        } as unknown as Parameters<ReturnType<typeof createChatRegistry>["register"]>[0]["deps"],
      });
    };
    registerChat("c");
    registerChat("d");
    const authStub = {
      notifyRpcError: () => {}, selectMethod: () => {}, cancel: () => {}, retire: () => {},
      state: () => "terminal-waiting" as const,
      describe: (id: string) => (id === "c" ? { state: "terminal-waiting" as const, methodIds: ["m1"] } : undefined),
    };
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const Module = require("node:module") as { _load: (...args: unknown[]) => unknown };
    const origLoad = Module._load;
    Module._load = function (this: unknown, request: string, ...rest: unknown[]) {
      if (request === "vscode") return vscodeApi;
      return origLoad.apply(this, [request, ...rest]);
    } as typeof Module._load;
    let panel: { activateChat(id: string, origin: string): void };
    try {
      const panelPath = require.resolve("../src/vscode/panel.js");
      delete require.cache[panelPath as keyof typeof require.cache];
      const panelSurfacePath = require.resolve("../src/vscode/panelSurface.js");
      delete require.cache[panelSurfacePath as keyof typeof require.cache];
      const panelCommandsPath = require.resolve("../src/vscode/panelCommands.js");
      delete require.cache[panelCommandsPath as keyof typeof require.cache];
      panel = require(panelPath).createPanel(
        { subscriptions: [] as unknown[], extensionUri: { toString: () => "" }, workspaceState: new Map() } as never,
        {
          registry,
          ...fixturePanelService({
            registry,
            catalog: () => [],
            consent: { has: () => true, grant: () => {}, flush: () => Promise.resolve() },
            resolveCwd: async () => ({ dir: "/w" }),
            createHostDeps: (() => ({})) as never,
            log: noopLog,
          }),
          catalog: () => [],
          consent: { has: () => true, grant: () => {}, flush: () => Promise.resolve() },
          setTurnInProgress: () => {},
          confirm: { confirm: async () => false },
          log: noopLog,
          auth: authStub,
          revealPanel: () => revealed.push("panel"),
        } as never,
      );
    } finally {
      Module._load = origLoad;
    }
    const provider = providers.get("schaltpult.chat.view")!;
    provider.resolveWebviewView({
      webview,
      onDidDispose: () => ({ dispose: () => undefined }),
      onDidChangeVisibility: () => ({ dispose: () => undefined }),
    });
    const flush = () => new Promise((r) => setTimeout(r, 0));
    return {
      posts,
      revealed,
      panel,
      receive: async (msg: Record<string, unknown>) => {
        receive(msg);
        await flush();
        await flush();
      },
    };
  }

  it("chat/auth-return focuses the owning chat and reveals the panel through the host seam", async () => {
    const h = loadPanelWithAuth();
    h.panel.activateChat("c", "panel"); // the auth card's owning chat is focused
    await new Promise((r) => setTimeout(r, 0));
    await h.receive({ command: "chat/auth-return", chatId: "c" });
    assert.deepEqual(h.revealed, ["panel"], "existing panel-reveal path invoked");
    const views = h.posts.filter((p) => p.t === "view" && p.view === "show-chat");
    assert.equal(views[views.length - 1].chatId, "c", "return targets the owning conversation");
  });
});
