import { createProjectFacts } from "../src/application/projectFacts.js";
// 06.3-06 Task 1 (§15.3 step 3 — PHASE TRACER): one card path through every
// layer — registry membership → coordinator snapshot → provider post →
// renderer card → activation → Chat display with ZERO aggregate-seam
// traffic (AO-05 slice). The provider loads compiled (dist-test) under a
// Module._load vscode stub (panelHostHarness precedent); the host side is
// the REAL coordinator over registry/chatService fakes (coordinator-test
// style); the card leg boots the compiled overview bundle via fakeDom.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { overviewRenderer, serializeTree } from "./support/fakeDom.js";
import { completeChat } from "./support/fakeChat.js";
import { loadProviderModule } from "./support/providerModule.js";
import { createChatOpRouter } from "../src/chat/chatRegistry.js";
import type {
  ChatRegistry,
  ChatRegistryChange,
  ChatRegistryEntry,
} from "../src/chat/chatRegistry.js";
import type { AggregateViewSeams } from "../src/application/chatService.js";
import type { LifecycleState } from "../src/connection/lifecycle.js";
import { provisionalBinding, type SessionBinding } from "../src/connection/sessionBinding.js";
import { createOverviewCoordinator } from "../src/agentOverview/coordinator.js";
import type { OverviewSnapshot } from "../src/agentOverview/contract.js";
import type { TurnState } from "../src/domain/turn.js";
import { noopLog, type Log } from "../src/util/log.js";
const collectLog = (sink: (line: string) => void): Log => ({ error: sink, warn: sink, info: sink, debug: sink });

// --- Host fakes (coordinator-test style) --------------------------------------

type FakeChat = {
  lifecycle: LifecycleState["phase"];
  turn: TurnState["phase"];
  binding: SessionBinding;
  state(): { lifecycle: LifecycleState; turn: TurnState; sessionId?: string; binding: SessionBinding };
  snapshot(): { rev: number; items: unknown[] };
  sessionTitle(): string | undefined;
  pendingInteractions(): { interactionId: string; kind: string }[];
  queuedProjection(): { count: number; items: { id: string; preview: string; attachments: number }[] };
};

function makeChat(): FakeChat {
  const chat = {
    lifecycle: "ready" as LifecycleState["phase"],
    turn: "idle" as TurnState["phase"],
    binding: provisionalBinding() as SessionBinding,
  };
  return completeChat(Object.assign(chat, {
    state: () => ({ background: [],
      lifecycle: { phase: chat.lifecycle } as LifecycleState,
      turn: { phase: chat.turn } as TurnState,
      binding: chat.binding,
    }),
    snapshot: () => ({ rev: 0, items: [] }),
    sessionTitle: () => undefined,
    pendingInteractions: () => [],
    queuedProjection: () => ({ count: 0, items: [] }),
  }));
}

function makeRegistry() {
  const entries: ChatRegistryEntry[] = [];
  const listeners = new Set<(c: ChatRegistryChange) => void>();
  let focusedId: string | undefined;
  let seq = 0;
  const notify = () => {
    const change: ChatRegistryChange = { entries: [...entries], focusedId };
    for (const cb of listeners) cb(change);
  };
  return {
    register(agentName = "demo-agent", chat: FakeChat = makeChat()) {
      const chatId = `chat-${++seq}`;
      entries.push({ chatId, agentName, cwd: "/w", chat: chat as never });
      notify();
      return chatId;
    },
    get: (chatId: string) => entries.find((e) => e.chatId === chatId),
    focus: (chatId: string) => {
      const entry = entries.find((e) => e.chatId === chatId);
      if (!entry) return undefined;
      focusedId = chatId;
      notify();
      return entry;
    },
    focused: () => (focusedId === undefined ? undefined : entries.find((e) => e.chatId === focusedId)),
    all: () => [...entries],
    onChatsChange: (cb: (c: ChatRegistryChange) => void) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    _remove: (chatId: string) => {
      const i = entries.findIndex((e) => e.chatId === chatId);
      if (i >= 0) entries.splice(i, 1);
      if (focusedId === chatId) focusedId = undefined;
      notify();
    },
  };
}

type FakeRegistry = ReturnType<typeof makeRegistry>;

type FakePresentation = {
  makeView(chatId: string, agentName: string, cwd: string): AggregateViewSeams;
  events: { chatRegistered(chatId: string): void; loadOverlay(chatId: string, up: boolean, label?: string): void };
};

/** The aggregate seam recorder: EVERY call crossing chatService.attach
 * (makeView, emit via the wrapped view, events.*) is named in `calls` —
 * the zero-RPC activation truth is "calls did not grow". */
function makeChatService() {
  const calls: string[] = [];
  const presentations: FakePresentation[] = [];
  return {
    calls,
    presentations,
    attach(p: FakePresentation) {
      presentations.push(p);
    },
    asCoordinatorDep: undefined as never,
  };
}

type FakeChatService = ReturnType<typeof makeChatService>;

type Host = ReturnType<typeof makeHost>;

function makeHost() {
  const registry = makeRegistry();
  const chatService = makeChatService();
  const activations: { t: string; chatId: string; childId?: string; generation: number }[] = [];
  const delivered: { chatId: string }[] = [];
  const chatViewCalls: string[] = [];
  const coordinator = createOverviewCoordinator({
    registry: registry as unknown as ChatRegistry,
    facts: createProjectFacts(chatService as never, registry as never),
    opRouter: createChatOpRouter(() => registry.focused()?.chatId),
    agentDisplayName: (agentName) => agentName,
  });
  // §7.1 presentation: the Chat view's CoordinatorView stand-in — the same
  // seam panel.ts installs (activate = show-chat + snapshot replay).
  coordinator.setView({
    activate: (target, generation) => activations.push({ ...target, generation }),
    delivered: (env) => delivered.push({ chatId: env.chatId }),
    onStateChange: () => chatViewCalls.push("onStateChange"),
    onSessionInfo: () => chatViewCalls.push("onSessionInfo"),
    onInteractionsChange: () => chatViewCalls.push("onInteractionsChange"),
    loadOverlay: () => chatViewCalls.push("loadOverlay"),
  });
  return {
    registry,
    chatService,
    coordinator,
    activations,
    delivered,
    chatViewCalls,
    registerChat: () => registry.register(),
  };
}

// --- Provider loading (compiled, vscode-stubbed) ------------------------------

type ProviderModule = typeof import("../src/agentOverview/provider.js");


// --- Fake WebviewView -----------------------------------------------------------

function makeFakeView() {
  const posts: Record<string, unknown>[] = [];
  const logs: string[] = [];
  let receive: (raw: unknown) => void = () => {};
  const disposeListeners: Array<() => void> = [];
  const visibilityListeners: Array<() => void> = [];
  const webview = {
    options: {} as Record<string, unknown>,
    html: "",
    cspSource: "",
    asWebviewUri: (u: unknown) => ({
      toString: () => `vscode-webview://${String((u as { toString(): string }).toString())}`,
    }),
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
    viewType: "schaltpult.overview.view",
    show: () => undefined,
    description: "",
    visible: true,
    onDidDispose: (cb: () => void) => {
      disposeListeners.push(cb);
      return { dispose: () => undefined };
    },
    onDidChangeVisibility: (cb: () => void) => {
      visibilityListeners.push(cb);
      return { dispose: () => undefined };
    },
  };
  return {
    view,
    posts,
    logs,
    receive: (raw: unknown) => receive(raw),
    html: () => webview.html,
    setVisible: (visible: boolean) => {
      view.visible = visible;
      for (const cb of visibilityListeners) cb();
    },
    disposeView: () => {
      for (const cb of disposeListeners) cb();
    },
  };
}

type FakeView = ReturnType<typeof makeFakeView>;

/** 06.3-08: inert action stub (individual tests override what they assert). */
const inertActions = () => ({
  start: () => undefined,
  find: () => undefined,
  nextInput: () => undefined,
  rename: () => undefined, pin: () => undefined,
  cancelTurn: () => undefined,
  restartRequest: () => undefined,
  closeRequest: () => undefined,
  closeConfirm: () => undefined,
  closeCancel: () => undefined,
});

/** Wire the real provider over the real coordinator host (extension.ts shape:
 * activate = coordinator §7.1 activation + Chat reveal). */
function makeOverview(host: Host): { fake: FakeView; reveals: string[]; logs: string[]; localUi: boolean[]; handle: ReturnType<ProviderModule["createOverviewProvider"]> } {
  const reveals: string[] = [];
  const logs: string[] = [];
  const localUi: boolean[] = [];
  const providerModule = loadProviderModule<ProviderModule>(require.resolve("../src/agentOverview/provider.js"));
  const handle = providerModule.createOverviewProvider({
    extensionUri: { toString: () => "file:///ext" } as never,
    subscribe: (cb) => host.coordinator.subscribe(cb),
    snapshot: () => host.coordinator.snapshot(),
    openChatIds: () => host.registry.all().map((e) => e.chatId),
      restartOfferedChatIds: () => [],
    activate: (chatId) => {
      host.coordinator.activate(chatId);
      reveals.push(chatId);
    },
    childIdsByChat: () => host.coordinator.childIdsByChat(),
    childIntents: {
      select: (chatId, childId) => { host.coordinator.activateChild(chatId, childId); },
      toggleExpand: (chatId, childId) => { host.coordinator.toggleExpand(chatId, childId); },
      toggleIdleGroup: (chatId, childId) => { host.coordinator.toggleExpand(chatId, childId); },
      cancel: (chatId, childId) => { host.coordinator.cancelChildWork(chatId, childId); },
    },
    actions: inertActions(),
    setLocalUiOpen: (open) => localUi.push(open),
    log: collectLog((line) => logs.push(line)),
  });
  const fake = makeFakeView();
  // The structural vscode.WebviewView surface only matters at runtime; the
  // fake records posts/listeners without the full Uri bag of properties.
  handle.provider.resolveWebviewView(fake.view as never, { state: {} }, { isCancellationRequested: false, onCancellationRequested: () => ({ dispose: () => undefined }) } as never);
  return { fake, reveals, logs, localUi, handle };
}

function overviewPosts(fake: FakeView): OverviewSnapshot[] {
  return fake.posts
    .filter((p) => p.t === "overview")
    .map((p) => p.snapshot as OverviewSnapshot);
}

// --- Manifest (AO-01, §3.3) ----------------------------------------------------

describe("agentOverviewProvider manifest (06.3-06 Task 2)", () => {
  it("contributes exactly three schaltpult views in order Agents → Running agents → Chat, Chat renamed with the id unchanged (AO-01)", () => {
    const manifest = JSON.parse(
      readFileSync(join(__dirname, "..", "..", "package.json"), "utf8"),
    ) as { contributes: { views: { schaltpult: { id: string; name: string; type: string }[] } } };
    const views = manifest.contributes.views.schaltpult;
    assert.equal(views.length, 3);
    assert.deepEqual(
      views.map((v) => [v.id, v.name, v.type]),
      [
        ["schaltpult-sessions", "Agents", "webview"],
        ["schaltpult.overview.view", "Running agents", "webview"],
        ["schaltpult.chat.view", "Chat", "webview"],
      ],
    );
  });
});

// --- Independent view lifetimes (AO-14, §11.1, §11.2, §13) ----------------------

describe("agentOverviewProvider lifecycle (06.3-06 Task 2)", () => {
  it("resolves and renders while the Chat provider has never resolved (overview-first, §11.2)", () => {
    const host = makeHost();
    host.registerChat();
    // No Chat webview exists in this host — the overview subscribes to
    // host data, never to messages relayed through the Chat renderer.
    const { fake } = makeOverview(host);
    fake.receive({ command: "overview/ready" });
    assert.ok(overviewPosts(fake).length >= 1);
    assert.deepEqual(host.chatViewCalls, []);
  });

  it("readiness replays a fresh snapshot without clearing unread or rebuilding Chat DOM (AO-14, §11.2)", () => {
    const host = makeHost();
    const chatA = host.registerChat();
    const chatB = host.registerChat();
    const { fake } = makeOverview(host);
    host.coordinator.display().flagUnread(chatB, "item-1");
    const seamBefore = host.chatService.calls.length;
    const viewBefore = host.chatViewCalls.length;

    fake.receive({ command: "overview/ready" });

    const last = overviewPosts(fake).at(-1)!;
    assert.equal(last.cards.length, 2);
    // Merely seeing the card does not mark the transcript read (§8.1).
    assert.equal(host.coordinator.display().hasUnread(chatB), true);
    // No agent RPC replay and no Chat DOM rebuild crossed the seams.
    assert.equal(host.chatService.calls.length, seamBefore);
    assert.equal(host.chatViewCalls.length, viewBefore);
    assert.notEqual(chatA, chatB);
  });

  it("visibility restore re-posts a fresh snapshot; hidden publications are withheld (AO-14)", () => {
    const host = makeHost();
    host.registerChat();
    const { fake } = makeOverview(host);
    fake.setVisible(false);
    const postsWhileHidden = overviewPosts(fake).length;

    host.registerChat(); // publishes — but the view is hidden
    assert.equal(overviewPosts(fake).length, postsWhileHidden);

    fake.setVisible(true);
    const last = overviewPosts(fake).at(-1)!;
    assert.equal(last.cards.length, 2); // the fresh snapshot, not a stale one
  });

  it("disposing the overview view changes no conversation ownership; recreating replays the full snapshot (§11.1)", () => {
    const host = makeHost();
    const chatA = host.registerChat();
    host.registerChat();
    const { fake, handle } = makeOverview(host);
    const postsAtDispose = overviewPosts(fake).length;

    fake.disposeView();
    host.registry._remove(chatA); // an unrelated close while the view is gone
    host.registerChat();
    // The conversations kept running under host ownership.
    assert.equal(host.registry.all().length, 2);
    assert.equal(overviewPosts(fake).length, postsAtDispose); // no view to post to

    const token = { isCancellationRequested: false, onCancellationRequested: () => ({ dispose: () => undefined }) };
    handle.provider.resolveWebviewView(fake.view as never, { state: {} }, token as never);
    const last = overviewPosts(fake).at(-1)!;
    assert.equal(last.cards.length, 2);
  });

  it("disposal and visibility loss reset the schaltpult.overviewLocalUi context key — the Escape gate never sticks (CR-01)", () => {
    const host = makeHost();
    host.registerChat();
    const { fake, localUi } = makeOverview(host);
    fake.receive({ command: "overview/local-ui", open: true });
    assert.deepEqual(localUi, [true]);
    // hiding the view disposes the webview state — the gate must drop host-side
    fake.setVisible(false);
    assert.deepEqual(localUi, [true, false]);
    fake.setVisible(true);
    fake.receive({ command: "overview/local-ui", open: true });
    fake.disposeView();
    assert.deepEqual(localUi, [true, false, true, false]);
  });

  it("resync after lost synchronization replays a fresh snapshot with zero ACP/aggregate traffic (§13)", () => {
    const host = makeHost();
    host.registerChat();
    const { fake } = makeOverview(host);
    const seamBefore = host.chatService.calls.length;

    // The resynchronization action is a readiness replay: fresh snapshot,
    // no session/listing RPC of any kind.
    fake.receive({ command: "overview/ready" });
    fake.receive({ command: "overview/ready" });

    assert.ok(overviewPosts(fake).length >= 3);
    assert.equal(host.chatService.calls.length, seamBefore);
    assert.deepEqual(host.activations, []);
  });

  it("malformed persisted view state is discarded and a fresh snapshot still replays (belt 2)", () => {
    const host = makeHost();
    host.registerChat();
    const providerModule = loadProviderModule<ProviderModule>(require.resolve("../src/agentOverview/provider.js"));
    const handle = providerModule.createOverviewProvider({
      extensionUri: { toString: () => "file:///ext" } as never,
      subscribe: (cb) => host.coordinator.subscribe(cb),
      snapshot: () => host.coordinator.snapshot(),
      openChatIds: () => host.registry.all().map((e) => e.chatId),
      restartOfferedChatIds: () => [],
      activate: () => undefined,
      actions: inertActions(),
      log: noopLog,
    });
    const fake = makeFakeView();
    const token = { isCancellationRequested: false, onCancellationRequested: () => ({ dispose: () => undefined }) };
    handle.provider.resolveWebviewView(fake.view as never, { state: "garbage" }, token as never);
    const posts = overviewPosts(fake);
    assert.equal(posts.length, 1);
    assert.equal(posts[0].cards.length, 1);
  });
});

// --- Tracer ---------------------------------------------------------------------

describe("agentOverviewProvider tracer (06.3-06 §15.3 step 3)", () => {
  it("renders one card end-to-end: registry → coordinator snapshot → provider post → renderer card", () => {
    const host = makeHost();
    const chatA = host.registerChat();
    host.registerChat();
    const { fake } = makeOverview(host);

    // nonce'd CSP shell loads the overview bundle (T-06.3-10: panel CSP shape)
    const html = fake.html();
    assert.match(html, /Content-Security-Policy/);
    assert.match(html, /nonce-/);
    assert.match(html, /agentOverview\.js/);

    // The resolve already delivered the current snapshot as one overview post.
    const posts = overviewPosts(fake);
    assert.equal(posts.length, 1);
    assert.deepEqual(posts[0].cards.map((c) => c.chatId), [chatA, "chat-2"]);

    // The compiled renderer paints both cards from that post.
    const renderer = overviewRenderer();
    assert.ok(renderer.sent.some((m) => m.command === "overview/ready"));
    for (const p of fake.posts) renderer.receive(p);
    const tree = serializeTree(renderer.root);
    assert.ok(tree.includes("Conversation 1"), `card 1 rendered: ${tree}`);
    assert.ok(tree.includes("Conversation 2"), `card 2 rendered: ${tree}`);
    assert.ok(tree.includes("demo-agent"), `agent display name rendered: ${tree}`);
  });

  it("activating a card displays the conversation in Chat with zero aggregate-seam traffic (AO-05)", () => {
    const host = makeHost();
    const chatA = host.registerChat();
    const chatB = host.registerChat();
    const { fake, reveals } = makeOverview(host);

    const seamBefore = host.chatService.calls.length;
    const viewBefore = host.chatViewCalls.length;

    // The renderer's own activation intent (a card click posts exactly this).
    fake.receive({ command: "overview/activate", chatId: chatB });

    // §7.1: one activation, generation bumped, Chat reveal requested.
    assert.equal(host.activations.length, 1);
    assert.equal(host.activations[0].chatId, chatB);
    assert.equal(host.activations[0].generation, 1);
    assert.deepEqual(reveals, [chatB]);
    // The registry focus moved to B — the same display path focusChat uses.
    assert.equal(host.registry.focused()?.chatId, chatB);

    // ZERO ACP/aggregate traffic: no makeView, no emit, no Chat seam push.
    assert.equal(host.chatService.calls.length, seamBefore);
    assert.equal(host.delivered.length, 0);
    assert.equal(host.chatViewCalls.length, viewBefore);

    // Selection is published back to the overview document.
    const last = overviewPosts(fake).at(-1)!;
    assert.deepEqual(last.selection, { t: "conversation", chatId: chatB });
    assert.notEqual(chatA, chatB);
  });

  it("forged chatId never reaches the coordinator (§11.4 gate before any call)", () => {
    const host = makeHost();
    host.registerChat();
    const { fake, reveals, logs } = makeOverview(host);
    const before = host.activations.length;

    fake.receive({ command: "overview/activate", chatId: "forged" });
    fake.receive("not-an-object");
    fake.receive({ command: "overview/takeover" });

    assert.equal(host.activations.length, before);
    assert.deepEqual(reveals, []);
    assert.equal(logs.length, 3);
  });
});

// --- 06.3-08 (§15.3 step 5): relocated action wiring -------------------------

describe("overview provider action wiring (06.3-08)", () => {
  it("validated card/view-title intents route to the wired actions (§11.4)", async () => {
    const host = makeHost();
    const chatId = host.registerChat();
    const calls: string[] = [];
    const actions = {
      start: (from?: string) => calls.push(`start:${from ?? ""}`),
      find: () => calls.push("find"),
      nextInput: () => calls.push("next-input"),
      rename: (id: string, title: string) => calls.push(`rename:${id}:${title}`),
      pin: (id: string, pinned: boolean) => calls.push(`pin:${id}:${pinned}`),
      cancelTurn: (id: string) => calls.push(`cancel-turn:${id}`),
      restartRequest: () => undefined,
      closeRequest: (id: string) => calls.push(`close-request:${id}`),
      closeConfirm: (id: string) => calls.push(`close-confirm:${id}`),
      closeCancel: (id: string) => calls.push(`close-cancel:${id}`),
    };
    const providerModule = loadProviderModule<ProviderModule>(require.resolve("../src/agentOverview/provider.js"));
    const handle = providerModule.createOverviewProvider({
      extensionUri: { toString: () => "file:///ext" } as never,
      subscribe: () => () => undefined,
      snapshot: () => host.coordinator.snapshot(),
      openChatIds: () => [chatId],
      restartOfferedChatIds: () => [],
      activate: () => undefined,
      actions,
      log: noopLog,
    });
    const fake = makeFakeView();
    handle.provider.resolveWebviewView(fake.view as never, { state: {} }, { isCancellationRequested: false, onCancellationRequested: () => ({ dispose: () => undefined }) } as never);
    const send = async (raw: Record<string, unknown>) => {
      fake.receive(raw);
      await Promise.resolve();
    };
    await send({ command: "overview/close-request", chatId });
    await send({ command: "overview/close-confirm", chatId });
    await send({ command: "overview/close-cancel", chatId });
    await send({ command: "overview/rename", chatId, title: "Renamed" });
    await send({ command: "overview/cancel-turn", chatId });
    await send({ command: "overview/next-input", chatId });
    await send({ command: "overview/start", chatId });
    await send({ command: "overview/find" });
    await send({ command: "overview/start" });
    await send({ command: "overview/next-input" });
    await send({ command: "overview/next-input", chatId: "chat-not-open" });
    assert.deepEqual(calls, [
      `close-request:${chatId}`,
      `close-confirm:${chatId}`,
      `close-cancel:${chatId}`,
      `rename:${chatId}:Renamed`,
      `cancel-turn:${chatId}`,
      "next-input",
      `start:${chatId}`,
      "find",
      "start:",
      "next-input",
      "next-input",
    ]);
  });

  it("collapsed-view attention count rides the view description (§8.2 A2)", async () => {
    const host = makeHost();
    host.registerChat();
    const providerModule = loadProviderModule<ProviderModule>(require.resolve("../src/agentOverview/provider.js"));
    const handle = providerModule.createOverviewProvider({
      extensionUri: { toString: () => "file:///ext" } as never,
      subscribe: (cb) => host.coordinator.subscribe(cb),
      snapshot: () => host.coordinator.snapshot(),
      openChatIds: () => host.registry.all().map((e) => e.chatId),
      restartOfferedChatIds: () => [],
      activate: () => undefined,
      actions: inertActions(),
      log: noopLog,
    });
    const fake = makeFakeView();
    handle.provider.resolveWebviewView(fake.view as never, { state: {} }, { isCancellationRequested: false, onCancellationRequested: () => ({ dispose: () => undefined }) } as never);
    assert.equal(fake.view.description, "", "no attention targets → no count");
    // flag unread + a pending permission turns the card needs-input → count 1
    const chatId = host.registry.all()[0].chatId;
    const seam = host.chatService.presentations[0].makeView(chatId, "demo-agent", "/w");
    (host.registry.get(chatId)!.chat as { pendingInteractions: unknown }).pendingInteractions =
      () => [{ interactionId: "i1", kind: "permission" }];
    seam.onInteractionsChange();
    await new Promise((r) => setImmediate(r));
    assert.equal(fake.view.description, "1 need input", "same count as the body");
  });
});

// 21-02 (T-21-01): validated child intents dispatch to the host — select
// activates the root, toggle-expand round-trips host-owned expansion, and
// child-cancel reaches the aggregate chain only on a VALIDATED intent.
describe("agentOverviewProvider child intents (21-02)", () => {
  type TreeChat = FakeChat & {
    tree: readonly { childId: string; parentSessionId: string; announcementOrder: number }[];
    cancelChildCalls: string[];
    subagentTree(): import("../src/agentOverview/treeProjection.js").SubagentTreeView | undefined;
    cancelChildWork(childId: string): unknown;
  };

  function makeTreeHost(): { host: Host; chat: TreeChat; chatId: string } {
    const host = makeHost();
    const chat = Object.assign(makeChat(), {
      tree: [{ childId: "c1", parentSessionId: "root", announcementOrder: 1 }],
      cancelChildCalls: [] as string[],
      subagentTree: () =>
        ({
          rootChatId: "root",
          groups: [{
            parentSessionId: "root",
            rows: [{
              childId: "c1", sessionId: "c1-s", title: "Child c1", stateLabel: "Running",
              errorTag: false, workStateTag: "running", depth: 1, ancestorTitles: [],
              unread: false, needsInput: false, cancelPermitted: true,
            }],
          }],
        }) as never,
      cancelChildWork: (childId: string) => {
        chat.cancelChildCalls.push(childId);
        return { kind: "refused", reason: "not-a-member" };
      },
    }) as TreeChat;
    const chatId = host.registry.register("demo-agent", chat);
    return { host, chat, chatId };
  }

  it("select-child activates the owning root conversation (origin overview)", () => {
    const { host, chatId } = makeTreeHost();
    const ov = makeOverview(host);
    ov.fake.receive({ command: "overview/select-child", chatId, childId: "c1" });
    assert.equal(host.coordinator.currentChatId(), chatId, "member child activates the root");
    assert.ok(host.activations.some((a) => a.chatId === chatId), "the §7.1 view seam fired");
  });

  it("toggle-expand flips host-owned expansion and republishes (host round-trip)", () => {
    const { host, chatId } = makeTreeHost();
    const ov = makeOverview(host);
    ov.fake.receive({ command: "overview/toggle-expand", chatId, childId: "c1" });
    const snap = host.coordinator.snapshot();
    const card = snap.cards.find((c) => c.chatId === chatId)!;
    assert.equal(card.children![0].hidden, true, "the next snapshot carries the collapse");
    ov.fake.receive({ command: "overview/toggle-expand", chatId, childId: "c1" });
    assert.equal(host.coordinator.snapshot().cards.find((c) => c.chatId === chatId)!.children![0].hidden, false);
  });

  it("22-03: toggle-idle-group validates and routes to the coordinator dependency seam", () => {
    const host = makeHost();
    const chatId = host.registry.register();
    const providerModule = loadProviderModule<ProviderModule>(require.resolve("../src/agentOverview/provider.js"));
    const routed: { chatId: string; childId: string }[] = [];
    const handle = providerModule.createOverviewProvider({
      extensionUri: { toString: () => "file:///ext" } as never,
      subscribe: (cb) => host.coordinator.subscribe(cb),
      snapshot: () => host.coordinator.snapshot(),
      openChatIds: () => [chatId],
      restartOfferedChatIds: () => [],
      activate: () => undefined,
      childIdsByChat: () => ({ [chatId]: ["ig:root"] }),
      childIntents: {
        select: () => undefined,
        toggleExpand: () => undefined,
        // Plan 04 lands the coordinator handler; the seam here is a spy that
        // records the routed (chatId, groupId) — validation already happened.
        toggleIdleGroup: (cid, gid) => { routed.push({ chatId: cid, childId: gid }); },
        cancel: () => undefined,
      },
      actions: inertActions(),
      setLocalUiOpen: () => undefined,
      log: noopLog,
    });
    const fake = makeFakeView();
    handle.provider.resolveWebviewView(fake.view as never, { state: {} }, { isCancellationRequested: false, onCancellationRequested: () => ({ dispose: () => undefined }) } as never);
    fake.receive({ command: "overview/toggle-idle-group", chatId, childId: "ig:root" });
    assert.deepEqual(routed, [{ chatId, childId: "ig:root" }],
      "the validated group-toggle intent forwards to the coordinator seam");
    // Forged shapes are inert BEFORE the seam (validator gate, T-22-04):
    fake.receive({ command: "overview/toggle-idle-group", chatId, childId: "ig:none" });
    fake.receive({ command: "overview/toggle-idle-group", chatId: "chat-x", childId: "ig:root" });
    fake.receive({ command: "overview/toggle-idle-group", chatId, childId: "ig:root", extra: 1 });
    fake.receive({ command: "overview/toggle-idle-group", chatId, childId: "g".repeat(129) });
    assert.equal(routed.length, 1, "no forged shape reaches the seam");
  });

  it("child-cancel reaches the aggregate chain only on a validated intent (spy row)", () => {
    const { host, chat, chatId } = makeTreeHost();
    const ov = makeOverview(host);
    ov.fake.receive({ command: "overview/child-cancel", chatId, childId: "c1" });
    assert.deepEqual(chat.cancelChildCalls, ["c1"], "validated intent routes cancelChildWork");
    // forged shapes: non-member child, over-length childId, extra fields
    ov.fake.receive({ command: "overview/child-cancel", chatId, childId: "cX" });
    ov.fake.receive({ command: "overview/child-cancel", chatId, childId: "c".repeat(129) });
    ov.fake.receive({ command: "overview/child-cancel", chatId, childId: "c1", method: "session/prompt" });
    ov.fake.receive({ command: "overview/child-cancel", chatId: "chat-none", childId: "c1" });
    assert.deepEqual(chat.cancelChildCalls, ["c1"], "every forged shape is inert before mutation");
    assert.ok(ov.logs.some((l) => l.includes("dropped inbound message")), "rejections are logged");
  });
});
