// Extracted from ./agentRemoval.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// AGT-03 removal e2e (03-02 Task 3): teardown ordering, wrong-agent
// isolation, refusal, double confirm and pending-state gating — driven
// through the ACTUAL compiled panel with a controlled `vscode` import,
// asserting real side effects (close counts, write ordering, posts).

import assert from "node:assert/strict";
import type { ChatAggregate, ChatAggregateArgs } from "../src/chat/chatTypes.js";
import { fixturePanelService } from "./support/chatServiceFixture.js";
import { completeChat } from "./support/fakeChat.js";
import type { ChatRegistry } from "../src/chat/chatRegistry.js";
import type { CatalogEntry } from "../src/discovery/catalog.js";
import type { ConsentStore } from "../src/discovery/consent.js";
import type { WorkingDirResult } from "../src/util/workingDir.js";
import type { AgentLiteralFormValues } from "../src/discovery/agentConfig.js";
import type { RemovalHandle } from "../src/webview/agentManagementController.js";

// --- fakes ---------------------------------------------------------------------

type FakeChat = ChatAggregate & {
  closeCalls: number;
  lifecyclePhase: string;
  turnPhase: string;
};

function fakeChat(): FakeChat {
  const chat = {
    closeCalls: 0,
    lifecyclePhase: "ready",
    turnPhase: "idle",
    start: async () => {},
    prompt: async () => {},
    cancelTurn: async () => {},
    close: async () => {
      chat.closeCalls += 1;
      chat.lifecyclePhase = "closed";
    },
    dispose: async () => {},
    state: () => ({
      lifecycle: { phase: chat.lifecyclePhase },
      turn: { phase: chat.turnPhase },
    }),
    snapshot: () => ({ rev: 0, items: [] }),
    latestUsage: () => undefined,
    sessionTitle: () => undefined,
    queuedProjection: () => ({ count: 0, items: [] }),
    authMethods: () => [],
  };
  return completeChat(chat) as unknown as FakeChat;
}

function fakeRegistry(events: string[]) {
  const entries = new Map<
    string,
    {
      chatId: string;
      agentName: string;
      cwd: string;
      chat: FakeChat;
      onStateChange?: ChatAggregateArgs["deps"]["onStateChange"];
    }
  >();
  let focusedId: string | undefined;
  let chatSeq = 0;
  const registry: ChatRegistry = {
    register(args: ChatAggregateArgs & { agentName: string }) {
      const chatId = args.chatId ?? `fake-chat-${++chatSeq}`;
      const chat = fakeChat();
      entries.set(chatId, {
        chatId,
        agentName: args.agentName,
        cwd: args.cwd,
        chat,
        onStateChange: args.deps.onStateChange,
      });
      return { chatId, chat };
    },
    get: (chatId) => entries.get(chatId),
    focus(chatId) {
      focusedId = chatId;
      return entries.get(chatId);
    },
    focused() {
      return focusedId === undefined ? undefined : entries.get(focusedId);
    },
    async close(chatId) {
      const entry = entries.get(chatId);
      entries.delete(chatId);
      if (focusedId === chatId) focusedId = undefined;
      events.push(`close:${chatId}`);
      await entry?.chat.close();
      // WR-01 repro: a closing chat reports its final closed state, exactly
      // like the real aggregate's onStateChange seam.
      entry?.onStateChange?.({
        lifecycle: { phase: "closed" },
        turn: { phase: "idle" },
        creatingSession: false,
        turnIdentity: { status: "absent" },
      });
    },
    all: () => [...entries.values()],
    onChatsChange: () => () => undefined,
    findBySession: () => undefined,
    reserveBySession: (() => Promise.reject(new Error("not used"))) as never,
    shutdownAll: async () => {},
  };
  return {
    registry,
    get(chatId: string) {
      return entries.get(chatId);
    },
    openIds: () => [...entries.keys()],
  };
}

const NOBS: CatalogEntry = {
  name: "nobs",
  agentDefinition: { command: "nobs", args: ["--acp"] },
};
const MY: CatalogEntry = {
  name: "myagent",
  agentDefinition: {
    command: "my-agent",
    args: ["--acp", "x y"],
    displayName: "My Agent",
  },
};

/** Fake settings: only `myagent` (+sibling) are removable; nobs is default-only. */
function fakeRemoval(events: string[]): {
  settings: Record<string, { command: string }>;
  removeAgent(name: string): Promise<RemovalHandle>;
  writes: string[];
} {
  const settings: Record<string, { command: string }> = {
    myagent: { command: "my-agent" },
    sibling: { command: "keep-me" },
  };
  const writes: string[] = [];
  return {
    settings,
    writes,
    removeAgent: async (name: string): Promise<RemovalHandle> => {
      if (!(name in settings)) {
        return {
          ok: false,
          refuse: name === "nobs" ? "default-only" : "not-found",
        };
      }
      return {
        ok: true,
        target: "user",
        apply: async () => {
          events.push(`write:${name}`);
          writes.push(name);
          delete settings[name];
          return {};
        },
      };
    },
  };
}

// --- harness --------------------------------------------------------------------

type PanelHandleForTest = {
  commands: { connectToAgent(): void };
  editAgent(name: string): void;
  requestRemoveAgent(name: string): Promise<void>;
  showAddForm(): void;
};

type HarnessDeps = {
  catalog?: () => CatalogEntry[];
  saveAgentLiteral?(
    values: AgentLiteralFormValues,
    opts?: { deleteOldKey?: string },
  ): Promise<{ target: "folder" | "workspace" | "user" } | { error: string }>;
  removeAgent?(name: string): Promise<RemovalHandle>;
  telemetry?: { event(name: string): void };
  panelVisible?: () => boolean;
  confirmUi?(message: string, confirmLabel: string): Promise<boolean>;
};

type Harness = {
  panel: PanelHandleForTest;
  posts: Record<string, unknown>[];
  logs: string[];
  registry: ReturnType<typeof fakeRegistry>;
  /** R05 (06.2-31): values that reached the literal-array write adapter. */
  literalSaves: { values: AgentLiteralFormValues; opts?: { deleteOldKey?: string } }[];
  infos: string[];
  confirms: { message: string; label: string }[];
  receive(msg: Record<string, unknown>): Promise<void>;
  lastView(view: string): Record<string, unknown> | undefined;
  flush(): Promise<void>;
};

function loadPanel(
  reg: ReturnType<typeof fakeRegistry>,
  extra: HarnessDeps = {},
): Harness {
  const posts: Record<string, unknown>[] = [];
  const logs: string[] = [];
  const infos: string[] = [];
  const confirms: { message: string; label: string }[] = [];
  const literalSaves: { values: AgentLiteralFormValues; opts?: { deleteOldKey?: string } }[] =
    [];
  let receive: (msg: unknown) => void = () => {};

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
      showInformationMessage: (text: string) => {
        infos.push(text);
        return undefined;
      },
      showWarningMessage: async () => undefined,
      showQuickPick: async () => undefined,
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
    const consentStore = { has: () => true, grant: () => {}, flush: () => Promise.resolve() } as ConsentStore;
    handle = panelModule.createPanel(context, {
      registry: reg.registry,
      ...fixturePanelService({
        registry: reg.registry,
        catalog: extra.catalog ?? (() => [NOBS, MY]),
        consent: consentStore,
        resolveCwd: async () => ({ dir: "/w" }) as WorkingDirResult,
        createHostDeps: (() => ({})) as never,
        log: (l: string) => logs.push(l),
      }),
      catalog: extra.catalog ?? (() => [NOBS, MY]),
      consent: consentStore,
      setTurnInProgress: () => {},
      saveAgentLiteral: async (
        values: AgentLiteralFormValues,
        opts?: { deleteOldKey?: string },
      ) => {
        literalSaves.push({ values, opts });
        return extra.saveAgentLiteral
          ? extra.saveAgentLiteral(values, opts)
          : { target: "user" };
      },
      removeAgent: extra.removeAgent,
      telemetry: extra.telemetry,
      panelVisible: extra.panelVisible,
      nativeMessages: {
        show: () => false,
        notifyOutsidePanel: (severity: "info" | "error", text: string) => {
          if (severity === "info") infos.push(text);
        },
      },
      confirm: {
        confirm:
          extra.confirmUi ??
          (async (message: string, label: string) => {
            confirms.push({ message, label });
            return true;
          }),
      },
      log: (l: string) => logs.push(l),
    });
  } finally {
    Module._load = origLoad;
  }
  const provider = providers.get("schaltpult.chat.view");
  assert.ok(provider, "panel must register its webview view provider");
  provider.resolveWebviewView(view);

  const flush = (): Promise<void> =>
    new Promise((r) => {
      setTimeout(r, 0);
    });
  return {
    panel: handle,
    posts,
    logs,
    registry: reg,
    literalSaves,
    infos,
    confirms,
    receive: async (msg) => {
      receive(msg);
      await flush();
      await flush();
    },
    lastView(viewName: string) {
      const found = posts.filter((p) => p.t === "view" && p.view === viewName);
      return found[found.length - 1];
    },
    flush,
  };
}

/** Starts a chat for the named agent; returns its chatId. */
async function startChat(h: Harness, agent: string): Promise<string> {
  await h.receive({ command: "welcome/click", name: agent });
  const shown = h.lastView("show-chat");
  assert.ok(shown, `chat for ${agent} must start and be shown`);
  const chatId = shown.chatId as string;
  h.panel.commands.connectToAgent(); // welcome via the palette command (D-03: chat/back removed)
  return chatId;
}

// --- tests ----------------------------------------------------------------------

describe("agent removal (AGT-03, D-07..D-10)", () => {

  it("quantified message when live chats exist (D-08)", async () => {
    const events: string[] = [];
    const reg = fakeRegistry(events);
    const h = loadPanel(reg, {
      removeAgent: fakeRemoval(events).removeAgent,
      panelVisible: () => false,
    });
    await startChat(h, "myagent");
    await startChat(h, "myagent");

    await h.panel.requestRemoveAgent("myagent");
    await h.flush();

    assert.equal(
      h.confirms[0].message,
      "Removing myagent stops its 2 running chats.",
    );
  });

  it("remove-cancel dismisses the pending card without teardown or write", async () => {
    const events: string[] = [];
    const reg = fakeRegistry(events);
    const removal = fakeRemoval(events);
    const h = loadPanel(reg, {
      removeAgent: removal.removeAgent,
      panelVisible: () => true,
    });
    const x1 = await startChat(h, "myagent");
    await h.panel.requestRemoveAgent("myagent");
    await h.flush();

    await h.receive({ command: "welcome/remove-cancel", agentName: "myagent" });

    assert.equal(reg.get(x1)!.chat.closeCalls, 0, "cancel keeps the chat");
    assert.deepEqual(removal.writes, []);
    const after = h.posts.length;
    await h.receive({
      command: "welcome/remove-confirm",
      agentName: "myagent",
    });
    assert.equal(h.posts.length, after, "pending state is consumed by cancel");
  });
});
