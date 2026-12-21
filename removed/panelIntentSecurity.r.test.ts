// Extracted from ./panelIntentSecurity.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// Panel intent security (T-1-12): a known, allow-listed command must not act
// on another or retired chat merely because it passes the command gate. These
// tests drive the ACTUAL compiled panel (and renderer) through a controlled
// `vscode` import / DOM stub — no mocking dependency — and assert on real
// side effects: aggregate stop/dispose counts, posted host messages, consent
// grants and context updates.

import { completeChat } from "./support/fakeChat.js";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import * as path from "node:path";
import type { ChatAggregate, ChatAggregateArgs } from "../src/chat/chatTypes.js";
import { fixturePanelService } from "./support/chatServiceFixture.js";
import type { ChatRegistry } from "../src/chat/chatRegistry.js";
import type { CatalogEntry } from "../src/discovery/catalog.js";
import type { ConsentStore } from "../src/discovery/consent.js";
import type { WorkingDirResult } from "../src/util/workingDir.js";
import type { RemovalHandle } from "../src/webview/agentManagementController.js";
import { ALLOWED_COMMANDS, validatePanelIntent, type PanelHostState } from "../src/wire/intentValidator.js";

// --- self-contained fakes ----------------------------------------------------

type FakeChat = ChatAggregate & {
  cancelCalls: number;
  closeCalls: number;
  disposeCalls: number;
  prompts: string[];
  notices: string[];
  lifecyclePhase: string;
  turnPhase: string;
  bindingState: string;
  bindingReason: string | undefined;
  bindingIntentKind: string;
  bindingSessionId: string | undefined;
  retryEstablishmentCalls: number;
};

function fakeChat(): FakeChat {
  const chat = {
    cancelCalls: 0,
    closeCalls: 0,
    disposeCalls: 0,
    prompts: [] as string[],
    notices: [] as string[],
    lifecyclePhase: "ready",
    turnPhase: "idle",
    bindingState: "established" as string,
    bindingReason: undefined as string | undefined,
    bindingIntentKind: "first-send" as string,
    bindingSessionId: "s1" as string | undefined,
    retryEstablishmentCalls: 0,
    start: async () => {},
    prompt: async (text: string) => {
      chat.prompts.push(text);
    },
    cancelTurn: async () => {
      chat.cancelCalls += 1;
    },
    // 40-14: the shared stop guard captures the displayed turn identity and
    // pending request identities — the fake derives them from its own state.
    turnIdentity: () => chat.turnPhase === "idle"
      ? { status: "absent" as const }
      : { status: "active" as const, generation: 1, turnToken: 1 },
    pendingInteractions: () => [],
    close: async () => {
      chat.closeCalls += 1;
      chat.lifecyclePhase = "closed";
    },
    dispose: async () => {
      chat.disposeCalls += 1;
      chat.lifecyclePhase = "closed";
    },
    state: () => ({
      lifecycle: { phase: chat.lifecyclePhase },
      turn: { phase: chat.turnPhase },
      binding: {
        state: chat.bindingState,
        ...(chat.bindingSessionId !== undefined ? { sessionId: chat.bindingSessionId } : {}),
        ...(chat.bindingReason !== undefined ? { reason: chat.bindingReason } : {}),
        intent: { kind: chat.bindingIntentKind },
      },
    }),
    retryEstablishment: async () => {
      chat.retryEstablishmentCalls += 1;
    },
    // 17-01 (QUEUE-03): the panel routes chat/send on host truth — the fake
    // stays idle so the direct-submitPrompt path keeps being exercised.
    busyForSend: () => false,
    enqueuePrompt: () => ({ count: 0, items: [] }),
    removeQueued: () => false,
    clearQueued: () => undefined,
    queuedProjection: () => ({ count: 0, items: [] }),
    snapshot: () => ({ rev: 0, items: [] }),
    appendNotice: (text: string) => {
      chat.notices.push(text);
    },
    latestUsage: () => undefined,
    sessionTitle: () => undefined,
    // 08-02: the restart controller's read-only identity observation.
    connectionIdentity: () => ({ chatId: "fake", generation: 1 }),
  };
  return completeChat(chat) as unknown as FakeChat;
}

const ENTRY: CatalogEntry = {
  name: "nobs",
  agentDefinition: { command: "nobs", args: [] },
} as unknown as CatalogEntry;

function fakeRegistry() {
  const entries = new Map<
    string,
    { chatId: string; agentName: string; cwd: string; chat: FakeChat }
  >();
  let current: FakeChat | undefined;
  let focusedId: string | undefined;
  let startCalls = 0;
  let chatSeq = 0;
  let lastStateChange:
    | ((s: { lifecycle: { phase: string }; turn: { phase: string } }) => void)
    | undefined;
  const listeners = new Set<
    (change: { entries: unknown[]; focusedId: string | undefined }) => void
  >();
  const notify = () => {
    const change = { entries: [...entries.values()], focusedId };
    for (const cb of listeners) cb(change);
  };
  const registry: ChatRegistry = {
    register(args: ChatAggregateArgs & { agentName: string }) {
      startCalls += 1;
      lastStateChange = args.deps.onStateChange as typeof lastStateChange;
      const chatId = args.chatId ?? `fake-chat-${++chatSeq}`;
      current = fakeChat();
      entries.set(chatId, {
        chatId,
        agentName: args.agentName,
        cwd: args.cwd,
        chat: current,
      });
      notify();
      return { chatId, chat: current };
    },
    get: (chatId) => entries.get(chatId),
    focus(chatId) {
      focusedId = chatId;
      notify();
      return entries.get(chatId);
    },
    focused() {
      return focusedId === undefined ? undefined : entries.get(focusedId);
    },
    async close(chatId) {
      const entry = entries.get(chatId);
      entries.delete(chatId);
      if (focusedId === chatId) focusedId = undefined;
      notify();
      await entry?.chat.close();
    },
    all: () => [...entries.values()],
    onChatsChange: (cb) => {
      listeners.add(cb as never);
      return () => listeners.delete(cb as never);
    },
    findBySession: () => undefined,
    reserveBySession: (() => Promise.reject(new Error("not used"))) as never,
    shutdownAll: async () => {},
  };
  return {
    registry,
    get startCalls() {
      return startCalls;
    },
    get current() {
      return current;
    },
    get openIds() {
      return [...entries.keys()];
    },
    get(chatId: string) {
      return entries.get(chatId);
    },
    /** Drives the panel's real onStateChange seam (the aggregate's channel);
     * keeps the fake chat's state() in sync like the real aggregate. */
    notifyLifecycle(phase: string): void {
      if (current !== undefined) current.lifecyclePhase = phase;
      lastStateChange?.({ lifecycle: { phase }, turn: { phase: "idle" } });
    },
  };
}

// --- VS Code stub + compiled panel loader -------------------------------------

type Receive = (msg: unknown) => Promise<void> | void;

type PanelHandleForTest = {
  onAgentsConfigChanged(): void;
  commands: { connectToAgent(): void };
  showAddForm(): void;
  editAgent(name: string): void;
  requestRemoveAgent(name: string): Promise<void>;
  /** 06.3-09: host-side activation + relocated card actions. */
  activateChat(chatId: string, origin: string): void;
  overview: {
    snapshot(): { cards: { chatId: string; title: string; unread: boolean }[] };
  };
  overviewActions: {
    closeRequest(chatId: string): void;
    rename(chatId: string, title: string): void;
  };
};

type PanelHarness = {
  panel: PanelHandleForTest;
  /** R05: values that reached the literal-array write adapter. */
  literalSaves: { name: string; displayName: string; command: string; args: string[] }[];
  setSaveTarget(
    t: { target: "folder" | "workspace" | "user" } | { error: string },
  ): void;
  posts: Record<string, unknown>[];
  turnContext: boolean[];
  logs: string[];
  registry: ReturnType<typeof fakeRegistry>;
  grants: { name: string }[];
  cwdGate: { hold(): void; release(): Promise<void> };
  receive: Receive;
  /** Latest view message of a given kind (e.g. "show-chat"). */
  lastView(view: string): Record<string, unknown> | undefined;
};

/** 06.3-09: host-side entries that replace the strip's removed webview
 * intents (chat/focus, chat/close, chat/rename). */
const settle = async (): Promise<void> => {
  await new Promise((r) => setTimeout(r, 0));
  await new Promise((r) => setTimeout(r, 0));
};
const closeRequest = async (chatId: string, h: PanelHarness): Promise<void> => {
  h.panel.overviewActions.closeRequest(chatId);
  await settle();
};

function loadPanel(
  registry: ReturnType<typeof fakeRegistry>,
  consentGranted: boolean,
  extraDeps: {
    saveAgentLiteral?(
      values: { name: string; displayName: string; command: string; args: string[] },
    ): Promise<{ target: "folder" | "workspace" | "user" } | { error: string }>;
    catalog?: () => CatalogEntry[];
    removeAgent?(name: string): Promise<RemovalHandle>;
    panelVisible?: () => boolean;
  } = {},
): PanelHarness {
  const posts: Record<string, unknown>[] = [];
  const turnContext: boolean[] = [];
  const logs: string[] = [];
  const grants: { name: string }[] = [];
  const literalSaves: { name: string; displayName: string; command: string; args: string[] }[] = [];
  let saveTarget:
    { target: "folder" | "workspace" | "user" } | { error: string } = {
    target: "user",
  };
  let held = false;
  let releaseCwd: (() => void) | undefined;
  const cwdDone = new Promise<void>((r) => {
    releaseCwd = r;
  });
  let receive: Receive = () => {};

  const webview = {
    options: undefined as unknown,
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
  const view = {
    webview,
    onDidDispose: () => ({ dispose: () => undefined }),
    onDidChangeVisibility: () => ({ dispose: () => undefined }),
  };
  const providers = new Map<string, { resolveWebviewView(v: unknown): void }>();
  const vscodeApi = {
  EventEmitter: class { event = () => ({ dispose: () => undefined }); fire() {} dispose() {} },
    Uri: { joinPath: () => ({ toString: () => "" }) },
    window: {
      createTreeView: () => ({ dispose: () => undefined, reveal: () => undefined, onDidCollapseElement: () => ({ dispose: () => undefined }), onDidExpandElement: () => ({ dispose: () => undefined }) }),
      registerWebviewViewProvider: (
        id: string,
        provider: { resolveWebviewView(v: unknown): void },
      ) => {
        providers.set(id, provider);
        return { dispose: () => undefined };
      },
      showWorkspaceFolderPick: async () => undefined,
      showOpenDialog: async () => undefined,
      showInformationMessage: async () => undefined,
    },
    commands: {
      registerCommand: () => ({ dispose: () => undefined }),
      executeCommand: async () => undefined,
    },
  };
  const context = {
    subscriptions: [] as unknown[],
    extensionUri: {},
    workspaceState: new Map(),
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
  let panelModule: {
    createPanel(context: unknown, deps: unknown): PanelHandleForTest;
  };
  let handle: PanelHandleForTest;
  try {
    const panelPath = require.resolve("../src/vscode/panel.js");
    delete require.cache[panelPath as keyof typeof require.cache];
    panelModule = require(panelPath);
    const consentStore = {
      has: () => consentGranted,
      grant: (name: string) => {
        grants.push({ name });
        consentGranted = true;
      },
      flush: () => Promise.resolve(),
    } as ConsentStore;
    handle = panelModule.createPanel(context, {
      registry: registry.registry,
      ...fixturePanelService({
        registry: registry.registry,
        catalog: extraDeps.catalog ?? (() => [ENTRY]),
        consent: consentStore,
        resolveCwd: async () => {
          while (held) await cwdDone;
          return { dir: "/w" } as WorkingDirResult;
        },
        createHostDeps: (() => ({})) as never,
        log: (l: string) => logs.push(l),
      }),
      catalog: extraDeps.catalog ?? (() => [ENTRY]),
      consent: consentStore,
      setTurnInProgress: (on: boolean) => turnContext.push(on),
      saveAgentLiteral:
        extraDeps.saveAgentLiteral ??
        (async (values: { name: string; displayName: string; command: string; args: string[] }) => {
          literalSaves.push(values);
          return saveTarget;
        }),
      removeAgent: extraDeps.removeAgent,
      panelVisible: extraDeps.panelVisible,
      confirm: { confirm: async () => false },
      log: (l: string) => logs.push(l),
    });
  } finally {
    Module._load = origLoad;
  }
  const provider = providers.get("schaltpult.chat.view");
  assert.ok(provider, "panel must register its webview view provider");
  provider.resolveWebviewView(view);

  const flush = () => new Promise((r) => setTimeout(r, 0));
  const wrappedReceive: Receive = async (msg) => {
    receive(msg);
    await flush();
    await flush();
  };


  return {
    panel: handle,
    literalSaves,
    setSaveTarget: (
      t: { target: "folder" | "workspace" | "user" } | { error: string },
    ) => {
      saveTarget = t;
    },
    posts,
    turnContext,
    logs,
    registry,
    grants,
    cwdGate: {
      hold: () => {
        held = true;
      },
      release: async () => {
        held = false;
        releaseCwd?.();
        await flush();
        await flush();
      },
    },
    receive: wrappedReceive,
    lastView(viewName: string) {
      const found = posts.filter((p) => p.t === "view" && p.view === viewName);
      return found[found.length - 1];
    },
  };
}

/** Starts one chat through the real welcome/click flow; returns its chatId. */
async function startOneChat(h: PanelHarness): Promise<string> {
  await h.receive({ command: "welcome/click", name: "nobs" });
  const shown = h.lastView("show-chat");
  assert.ok(shown, "positive control: a chat must have started and be shown");
  assert.equal(typeof shown.chatId, "string");
  return shown.chatId as string;
}

// --- Task 1: owning Stop identity at the actual bridge -------------------------

describe("panel intent security", () => {

  describe("chat/close affordances (D-03)", () => {

    it("forged chat/close with a wrong or unknown chatId is a no-op (unknown command since 06.3-09)", async () => {
      const h = loadPanel(fakeRegistry(), true);
      const chatId = await startOneChat(h);
      const chat = h.registry.current!;
      h.panel.commands.connectToAgent(); // welcome via the palette command (D-03: chat/back removed)

      await h.receive({ command: "chat/close", chatId: "chat-evil" });
      await h.receive({ command: "chat/close", chatId: 42 });
      await h.receive({ command: "chat/close" });

      assert.equal(chat.closeCalls, 0);
      assert.deepEqual(h.registry.openIds, [chatId]);
    });
  });

  it("chat/back is no longer an intent: the allow-list gate drops it, logged, with no state change (D-03)", async () => {
    const h = loadPanel(fakeRegistry(), true);
    const chatId = await startOneChat(h);
    const posts = h.posts.length;
    await h.receive({ command: "chat/back", chatId });
    assert.equal(h.posts.length, posts, "a dropped command posts nothing");
    assert.ok(
      h.logs.some((l) => l.includes("chat/back")),
      "the drop is logged",
    );
    assert.equal(
      h.lastView("show-chat")!.chatId,
      chatId,
      "the view is unchanged",
    );
  });

  // 06.3-09: the two chat/new overlay tests (select-agent posting matrix and
  // the config-change re-push) were removed with the strip — the overlay's
  // only entry point (the strip's + control) no longer exists; New
  // conversation routes through the unified launcher (overviewActions.start).
});

describe("R05 literal argv intent security (06.2-31)", () => {

  it("plan 19: the legacy text command is gone from the allow-list and cannot act", async () => {
    assert.equal(ALLOWED_COMMANDS.has("agent-form/submit"), false, "text command removed from the allow-list");
    const h = loadPanel(fakeRegistry(), true);
    h.panel.showAddForm();
    const postsBefore = h.posts.length;
    await h.receive({
      command: "agent-form/submit",
      values: { name: "x", displayName: "", command: "c", argsInput: "--acp" },
    });
    assert.deepEqual(h.literalSaves, [], "no literal write fires either");
    assert.equal(h.posts.length, postsBefore, "the unknown command posts nothing");
  });
});

// --- 06.2-17 Task 2 (R07): exhaustive validator ownership + dispatch coverage ---

describe("R07 exhaustive intent validator coverage", () => {
  const rich = (): PanelHostState => ({
    view: "show-chat",
    chatId: "c",
    live: true,
    crashed: true,
    openChatIds: ["c", "other"],
    pendingCloseChatId: "c",
    pendingForm: undefined,
    pendingRemoveAgent: "nobs",
    authFlow: { chatId: "c", state: "waiting-pick", methodIds: ["m1"] },
    pendingInteractions: [
      { kind: "permission", interactionId: "pi", options: ["po"], locationCount: 1 },
      { kind: "elicitation", interactionId: "fi", mode: "form", options: [] },
      { kind: "elicitation", interactionId: "ui", mode: "url", options: [] },
    ],
    toolItems: [
      {
        toolCallId: "t1",
        locations: [{ path: "/p" }],
        diffs: [{ available: true }],
        hasRawInput: true,
        hasRawOutput: true,
      },
    ],
    sessionOptions: {
      source: "configOptions",
      options: [{ id: "cfg", values: [{ value: "v" }] }],
    } as PanelHostState["sessionOptions"],
    loadInProgressChatId: "c",
    recovery: { chatId: "c", retryable: true, offersNewSession: true },
    pendingNewSessionChatId: "c",
  });

  it("editor tool intents (open-location both paths, review-diff, copy-raw) accept only in-bounds host state", () => {
    const s = rich();
    assert.equal(validatePanelIntent({ command: "tool/open-location", chatId: "c", toolCallId: "t1", locationIndex: 0 }, s).accepted, true);
    assert.equal(validatePanelIntent({ command: "tool/open-location", chatId: "c", interactionId: "pi", index: 0 }, s).accepted, true);
    assert.equal(validatePanelIntent({ command: "tool/review-diff", chatId: "c", toolCallId: "t1", diffIndex: 0 }, s).accepted, true);
    assert.equal(validatePanelIntent({ command: "tool/copy-raw", chatId: "c", toolCallId: "t1", field: "output" }, s).accepted, true);
    assert.equal(validatePanelIntent({ command: "tool/open-location", chatId: "c", toolCallId: "t1", locationIndex: 9 }, s).accepted, false);
    assert.equal(validatePanelIntent({ command: "tool/review-diff", chatId: "c", toolCallId: "nope", diffIndex: 0 }, s).accepted, false);
  });

  it("recovery intents accept on the owning retryable/offered state and reject everything adjacent", () => {
    const s = rich();
    assert.equal(validatePanelIntent({ command: "recovery/retry", chatId: "c" }, s).accepted, true);
    assert.equal(validatePanelIntent({ command: "recovery/new-session", chatId: "c" }, s).accepted, true);
    assert.equal(validatePanelIntent({ command: "recovery/new-session-confirm", chatId: "c" }, s).accepted, true);
    assert.equal(validatePanelIntent({ command: "recovery/new-session-cancel", chatId: "c" }, s).accepted, true);
    assert.equal(validatePanelIntent({ command: "recovery/retry", chatId: "other" }, s).accepted, false);
  });

  it("R01/R07 ownership: the compatibility facade is gone and the validator bodies live in intentValidator", () => {
    // N-5: the panelContract facade was deleted; importers use the owning modules.
    assert.equal(
      existsSync(path.resolve(__dirname, "../../src/webview/panelContract.ts")),
      false,
      "the panelContract facade must not return",
    );
    const wire = readFileSync(
      path.resolve(__dirname, "../../src/wire/protocol.ts"),
      "utf8",
    );
    assert.ok(!wire.includes("export function validatePanelIntent"), "the wire DTO module must not own the validator");
    assert.ok(!wire.includes("export const ALLOWED_COMMANDS"), "the allow-list must live in the host-owned intentValidator");
    const validator = readFileSync(
      path.resolve(__dirname, "../../src/wire/intentValidator.ts"),
      "utf8",
    );
    assert.ok(validator.includes("export function validatePanelIntent"), "intentValidator owns the validator");
  });
});
