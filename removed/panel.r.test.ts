// Extracted from ./panel.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// Panel contract tests (G-01-2): the containment contract for long
// unbreakable stderr/crash tokens lives in the served shell styles, so the
// tests pin it at the seam that ships it (PANEL_STYLES).

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderer, type Element } from "./support/fakeDom.js";
import { fixturePanelService } from "./support/chatServiceFixture.js";
import { validatePanelIntent, type PanelHostState } from "../src/wire/intentValidator.js";
import { PANEL_STYLES } from "../src/webview/styles.js";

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
  }[] = [{ name: "nobs", agentDefinition: { command: "nobs", args: ["--acp"] } }];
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
          log: () => {},
        }),
        catalog: () => entries,
        consent: { has: () => true, grant: () => {}, flush: () => Promise.resolve() },
        setTurnInProgress: () => {},
        confirm: { confirm: async () => false },
        log: () => {},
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

function rule(selector: string): string {
  const match = PANEL_STYLES.match(
    new RegExp(
      `${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\{[^}]*\\}`,
    ),
  );
  assert.ok(match, `missing rule for ${selector} in PANEL_STYLES`);
  return match[0];
}

describe("panel", () => {
  it("wraps long tokens inside .stderr .text rows (overflow-wrap: anywhere)", () => {
    assert.ok(
      rule(".stderr .text").includes("overflow-wrap: anywhere"),
      "stderr text rows must break unbreakable tokens",
    );
  });

  it("wraps long tokens inside .crash .text rows (overflow-wrap: anywhere)", () => {
    assert.ok(
      rule(".crash .text").includes("overflow-wrap: anywhere"),
      "crash text rows must break unbreakable tokens",
    );
  });

  it("clips the timeline horizontally so a wide row cannot inflate the document ([data-role='timeline'] overflow-x: hidden)", () => {
    assert.ok(
      rule("[data-role='timeline']").includes("overflow-x: hidden"),
      "timeline must clip horizontal overflow",
    );
  });

  it("pins the G-01-2 repro: a ~1000-char unbreakable stderr token stays contained by the shell styles", () => {
    // The renderer is DOM-only; the containment contract ships in PANEL_STYLES.
    // Both belts asserted together: token-level wrapping + container clipping.
    assert.ok(rule(".stderr .text").includes("overflow-wrap: anywhere"));
    assert.ok(rule("[data-role='timeline']").includes("overflow-x: hidden"));
  });

  it("defines shared theme-aware control classes resolved from --vscode-button* variables (06.1 AC 6)", () => {
    const primary = rule(".btn-primary");
    assert.ok(primary.includes("var(--vscode-button-background)"));
    assert.ok(primary.includes("var(--vscode-button-foreground)"));
    const secondary = rule(".btn-secondary");
    assert.ok(secondary.includes("var(--vscode-button-secondaryBackground"));
    assert.ok(secondary.includes("var(--vscode-button-secondaryForeground"));
    assert.ok(/\.btn-primary:focus-visible,\s*\.btn-secondary:focus-visible\s*\{[^}]*--vscode-focusBorder/.test(PANEL_STYLES),
      "focus outlines resolve from --vscode-focusBorder");
    assert.ok(/\[data-role='status-bar'\] \.status-controls select[^{]*\{[^}]*text-overflow:\s*ellipsis/.test(PANEL_STYLES),
      "status-bar values ellipsize");
  });

  it("no browser-default button remains in chat-pane renderers — every button carries a class (06.1 AC 6)", () => {
    const buttonsOf = (r: ReturnType<typeof renderer>): Element[] => r.root.querySelectorAll("button");
    const views: { label: string; act: (r: ReturnType<typeof renderer>) => void }[] = [
      { label: "welcome", act: (r) => r.receive({ t: "view", view: "welcome", catalog: [{ name: "a", displayName: "A" }, { name: "b", displayName: "B" }] }) },
      {
        label: "show-chat + panel + auth + crash",
        act: (r) => {
          r.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/ws", bannerTitle: "T", sessionOptions: { source: "configOptions", options: [
            { id: "mode", name: "Mode", category: "mode", currentValue: "a", values: [{ value: "a", label: "Ask" }] },
          ] } });
          r.root.querySelector("[data-role='options-opener']")?.click();
          r.receive({ t: "auth", chatId: "c", state: "waiting-pick", methods: [{ id: "m1", name: "OAuth", type: "oauth" }] });
          r.receive({ t: "op", chatId: "c", rev: 1, op: { kind: "append", item: { type: "crash", id: "x", text: "boom" } } });
          r.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/ws", bannerTitle: "T" });
          // rebuild shell then append crash row + close-confirm on a strip
          r.receive({ t: "strip", tabs: [{ chatId: "c", title: "T", agentName: "a", stateWord: "ready", focused: true, unread: false, closable: true }] });
          r.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/ws", bannerTitle: "T" });
          r.receive({ t: "op", chatId: "c", rev: 1, op: { kind: "append", item: { type: "crash", id: "x", text: "boom" } } });
          r.receive({ t: "close/confirm", chatId: "c" });
        },
      },
      { label: "consent", act: (r) => r.receive({ t: "view", view: "consent", chatId: "k", agentName: "a", displayName: "A", command: "c", args: [], localCodeWarning: "w", npxNote: null }) },
      { label: "add-form", act: (r) => r.receive({ t: "view", view: "add-form", errors: { name: "bad" }, overrideConfirm: { name: "x" } }) },
      {
        label: "add-form (R05 literal prefill)",
        act: (r) =>
          r.receive({
            t: "view",
            view: "add-form",
            prefill: { name: "a", displayName: "", command: "c" },
            prefillArgs: ["--acp", 'a "b" c', ""],
            literalValues: { name: "a", displayName: "", command: "c", args: ["--acp", 'a "b" c', ""] },
          }),
      },
      {
        label: "interactions + replacement",
        act: (r) => {
          r.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/ws", bannerTitle: "T" });
          r.receive({ t: "interactions", chatId: "c", autoApprove: false, interactions: [
            { kind: "permission", interactionId: "p1", title: "T", toolKind: "execute", rawInput: "{}", locations: [{ path: "/f" }], options: [{ optionId: "allow", name: "Allow once", kind: "allow_once" }] },
            { kind: "elicitation", interactionId: "e1", mode: "form", message: "m", fields: [{ name: "n", label: "L", control: "text", required: false }], required: [] },
            { kind: "elicitation", interactionId: "u1", mode: "url", message: "m", url: "https://x/y", urlHost: "x", urlOpenable: true },
          ], settled: [], settledElicitations: [] });
          r.receive({ t: "replacement/catalog", liveChatId: "c", catalog: [{ name: "a", displayName: "A" }] });
        },
      },
      { label: "remove-confirm", act: (r) => r.receive({ t: "remove/confirm-card", agentName: "a", liveChats: 0 }) },
    ];
    for (const { label, act } of views) {
      const r = renderer();
      act(r);
      const buttons = buttonsOf(r);
      assert.ok(buttons.length > 0, `${label}: view must exercise buttons`);
      for (const b of buttons) {
        assert.ok(b.className.length > 0, `${label}: unclassed <button> "${b.textContent}"`);
      }
    }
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

    it("chat/close is no longer a webview intent — rejected as unknown everywhere (06.3-09)", () => {
      for (const view of ["welcome", "show-chat", "consent"] as const) {
        const state: PanelHostState = {
          ...welcome,
          view,
          chatId: "a",
          live: true,
        };
        assert.ok(
          !validatePanelIntent({ command: "chat/close", chatId: "a" }, state)
            .accepted,
        );
      }
    });
  });

  describe("catalog invalidation on schaltpult.agents change (AGT-06, D-12)", () => {
    it("a config change outside select-agent posts no overlay; welcome re-pushes the re-read catalog (WR-01)", () => {
      const h = loadPanelWithMutableCatalog();
      h.setCatalog(["nobs", "hand-added"]);
      const before = h.posts.length;
      h.onAgentsConfigChanged();
      assert.ok(
        !h.posts.slice(before).some((p) => p.t === "replacement/catalog"),
        "welcome view never receives the replacement/catalog overlay",
      );
      const push = h.posts
        .slice(before)
        .find((p) => p.t === "view" && p.view === "welcome") as
        { catalog?: { name: string }[] } | undefined;
      assert.ok(push, "config change re-tracks the welcome view message");
      assert.deepEqual(
        push!.catalog!.map((e) => e.name),
        ["nobs", "hand-added"],
        "the push carries the freshly re-read catalog, not a cached one",
      );
    });
  });
});

describe("load overlay (06-02, HIST-08)", () => {

  it("spinner degrades to a static glyph under prefers-reduced-motion; no hard-coded hex in the new styles", () => {
    assert.ok(PANEL_STYLES.includes("@media (prefers-reduced-motion: reduce)"));
    const overlayRules = PANEL_STYLES.split("\n").filter((l) => l.includes("load-overlay") || l.includes("load-spinner") || l.includes("notice-sub"));
    assert.ok(overlayRules.length > 0);
    for (const rule of overlayRules) assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(rule), `no hex in: ${rule}`);
  });

  it("package.json: schaltpult.cancelCurrentTurn when-clause masks Escape while the overlay is up", () => {
    const pkg = JSON.parse(readFileSync(join(process.cwd(), "package.json"), "utf8"));
    const binding = pkg.contributes.keybindings.find(
      (k: { command: string }) => k.command === "schaltpult.cancelCurrentTurn",
    );
    assert.ok(binding.when.includes("schaltpult.loadOverlay"), `when-clause must mask the turn cancel: ${binding.when}`);
  });
});
