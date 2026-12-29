// Focused tests for the shared fixtures added by T02c: authority/host-state
// builders, coordinator host fakes, fake WebviewView, agents view fixtures,
// attention world, diagnostics harness, panel-close fixture and post queries.
import assert from "node:assert/strict";
import { Element } from "./support/fakeDom.js";
import { panelHostState } from "./support/panelHostState.js";
import {
  allowingProjects,
  authorityFacts,
  childViewState,
  countCalls,
  DEFAULT_TAB_ID,
  rootViewState,
} from "./support/authorityFixture.js";
import {
  chatOf,
  createHostHarness,
  makeFakeChat,
  makeFakeChatService,
  makeFakeRegistry,
} from "./support/overviewCoordinatorFakes.js";
import {
  cancellationToken,
  fakeWebviewView,
  resolveView,
} from "./support/fakeWebviewView.js";
import {
  actionLabels,
  agentRow,
  agentsSnapshot,
  agentsSnapshotAt,
  hintRow,
  intentsSent,
  liveSessionRow,
  loadMoreRow,
  localSessionRow,
  rowById,
} from "./support/agentsViewFixtures.js";
import { attentionWorld } from "./support/attentionWorld.js";
import {
  bootDiagnostics,
  diagnosticEntry,
  diagnosticsFrame,
} from "./support/diagnosticsFeatureHarness.js";
import { panelCloseFixture } from "./support/panelCloseFixture.js";
import { fakeChat } from "./support/fakeChat.js";
import {
  hangingPrompt,
  lastAttachments,
  lastInteractionsPost,
  lastPost,
  lastView,
  notices,
  permitOnPrompt,
  postsOf,
} from "./support/panelHostHarness.js";
import { trackedHostPanel } from "./support/panelTestKit.js";

describe("support/panelHostState and authorityFixture", () => {
  it("builds a complete base state and applies overrides", () => {
    const base = panelHostState();
    assert.equal(base.view, "show-chat");
    assert.equal(base.chatId, "c1");
    assert.equal(base.live, true);
    assert.deepEqual(base.openChatIds, ["c1"]);
    assert.deepEqual(base.pendingInteractions, []);
    assert.deepEqual(base.toolItems, []);
    assert.equal(base.sessionOptions, null);
    const overridden = panelHostState({ view: "welcome", chatId: "", live: false, openChatIds: [] });
    assert.equal(overridden.view, "welcome");
    assert.equal(overridden.live, false);
  });

  it("builds inert authority facts, named project sets and view states", () => {
    const f = authorityFacts();
    assert.equal(f.lease(), "active");
    assert.equal(f.tabId(), DEFAULT_TAB_ID);
    assert.equal(f.boundProjectId(), undefined);
    assert.equal(f.projectExists("p1"), true);
    assert.equal(f.projectExists("p2"), false);
    assert.equal(f.chatExists("p1", "c1"), true);
    assert.equal(f.generationOf("p1", "c1"), 3);
    assert.equal(f.generationOf("p1", "c2"), undefined);
    assert.equal(f.requestOwnerOf("p1", "c1", 1, "i"), "unknown");
    assert.deepEqual(f.restartOfferedChatIds!("p1"), []);

    const projects = allowingProjects(["p1", "p2"]);
    assert.equal(projects.projectExists("p1"), true);
    assert.equal(projects.projectExists("p3"), false);

    const root = rootViewState({ chatId: "c2" });
    assert.equal(root.view, "show-chat");
    assert.equal(root.chatId, "c2");
    const child = childViewState({ chatId: "c3" });
    assert.equal(child.view, "show-child");
    assert.equal(child.live, false);
    assert.equal(child.chatId, "c3");
  });

  it("provides a typed call counter", () => {
    const counter = countCalls(["projectExists", "chatExists"] as const);
    assert.deepEqual(counter.calls, { projectExists: 0, chatExists: 0 });
    counter.hit("chatExists");
    counter.hit("chatExists");
    assert.equal(counter.calls.chatExists, 2);
    assert.equal(counter.calls.projectExists, 0);
  });
});

describe("support/overviewCoordinatorFakes", () => {
  it("fake chat exposes the aggregate shape with live defaults", () => {
    const chat = makeFakeChat();
    assert.equal(chat.lifecycle, "ready");
    assert.equal(chat.turn, "idle");
    assert.deepEqual(chat.pendingInteractions(), []);
    assert.deepEqual(chat.queuedProjection(), { count: 0, items: [] });
    assert.deepEqual(chat.turnIdentity(), { status: "absent" });
    assert.equal(chat.subagentTree(), undefined);
    assert.deepEqual(chat.cancelChildCalls, []);
    assert.deepEqual(chat.cancelChildWork("c1"), { kind: "refused", reason: "not-a-member" });
    assert.deepEqual(chat.cancelChildCalls, ["c1"]);
  });

  it("fake registry registers a chat, returns { chatId, chat }, notifies and removes", () => {
    const registry = makeFakeRegistry();
    const changes: string[][] = [];
    registry.onChatsChange((c) => changes.push(c.entries.map((e) => e.chatId)));
    const chat = makeFakeChat();
    const registered = registry.register("demo-agent", chat);
    assert.equal(registered.chat, chat);
    assert.equal(registry.get(registered.chatId)!.chat, chat);
    assert.equal(chatOf({ registry }, registered.chatId), chat);
    assert.equal(registry.focus(registered.chatId)?.chatId, registered.chatId);
    assert.equal(registry.focused()?.chatId, registered.chatId);
    registry._remove(registered.chatId);
    assert.equal(registry.get(registered.chatId), undefined);
    assert.equal(registry.focused(), undefined);
    assert.deepEqual(changes, [[registered.chatId], [registered.chatId], []]);
  });

  it("chat service guard keeps only the owning attachment's seams live", () => {
    const calls: string[] = [];
    const makePresentation = (label: string) => ({
      makeView: () => ({
        emit: () => calls.push(`${label}:emit`),
        onStateChange: () => calls.push(`${label}:state`),
        onSessionInfo: () => calls.push(`${label}:info`),
        onInteractionsChange: () => calls.push(`${label}:interactions`),
      }),
      events: {
        chatRegistered: () => calls.push(`${label}:registered`),
        loadOverlay: () => calls.push(`${label}:overlay`),
      },
    });
    const service = makeFakeChatService({ guarded: true });
    const detachFirst = service.attach(makePresentation("a") as never);
    const firstSeam = service.attached[0]!.makeView("c1", "demo-agent", "/w");
    firstSeam.onStateChange({} as never);
    firstSeam.onSessionInfo({} as never);
    firstSeam.onInteractionsChange();
    firstSeam.onQueuedChange?.({ count: 1, items: [] } as never);
    firstSeam.onSubagentsChange?.({ rootChatId: "c1", childId: "k1" });
    service.attached[0]!.events.chatRegistered("c1");
    service.attached[0]!.events.loadOverlay("c1", true, "load");
    assert.deepEqual(calls, [
      "a:state", "a:info", "a:interactions", "a:registered", "a:overlay",
    ]);

    const detachSecond = service.attach(makePresentation("b") as never);
    firstSeam.onStateChange({} as never);
    service.attached[0]!.events.chatRegistered("c1");
    service.attached[1]!.events.chatRegistered("c1");
    assert.deepEqual(calls.slice(5), ["b:registered"]);

    detachFirst();
    assert.equal(service.detaches(), 1);
    service.attached[1]!.events.chatRegistered("c2");
    assert.equal(calls.at(-1), "b:registered", "detaching a stale attachment leaves the owner live");
    detachSecond();
    assert.equal(service.detaches(), 2);
    service.attached[1]!.events.chatRegistered("c2");
    assert.equal(calls.at(-1), "b:registered", "detaching the owner stops its seams");
    assert.equal(service.presentations.length, 2);
    assert.equal(service.calls.length, 0);
  });

  it("unguarded service passes seams through and host harness wires the coordinator", () => {
    const calls: string[] = [];
    const unguarded = makeFakeChatService({ guarded: false });
    unguarded.attach({
      makeView: () => ({ onStateChange: () => calls.push("state") }),
      events: { chatRegistered: () => calls.push("registered"), loadOverlay: () => undefined },
    } as never);
    unguarded.attached[0]!.makeView("c", "a", "/w").onStateChange({} as never);
    assert.deepEqual(calls, ["state"]);

    const host = createHostHarness({ agentDisplayName: (name) => name });
    const chatId = host.addChat();
    assert.ok(host.seams.has(chatId));
    assert.equal(host.registerChat(), "chat-2");
    host.coordinator.activate(chatId);
    assert.equal(host.activations.at(-1)?.chatId, chatId);
    assert.ok(host.delivered.length === 0);
    assert.ok(host.snapshots.length > 0);
  });
});

describe("support/fakeWebviewView", () => {
  it("records posts, delivers messages and drives visibility/dispose listeners", () => {
    const fake = fakeWebviewView("test.view");
    const messages: unknown[] = [];
    fake.view.webview.onDidReceiveMessage((raw) => messages.push(raw));
    fake.receive({ command: "ping" });
    assert.deepEqual(messages, [{ command: "ping" }]);
    assert.equal(fake.view.viewType, "test.view");
    void fake.view.webview.postMessage({ t: "frame" });
    assert.deepEqual(fake.posts, [{ t: "frame" }]);
    fake.view.webview.html = "<html></html>";
    assert.equal(fake.html(), "<html></html>");

    let visibility = 0;
    let disposed = 0;
    fake.view.onDidChangeVisibility(() => { visibility += 1; });
    fake.view.onDidDispose(() => { disposed += 1; });
    fake.setVisible(false);
    assert.equal(fake.view.visible, false);
    fake.disposeView();
    assert.equal(visibility, 1);
    assert.equal(disposed, 1);
    assert.match(fake.view.webview.asWebviewUri({ toString: () => "x" }).toString(), /vscode-webview:\/\/x/);
  });

  it("resolveView hands a typed cancellation token and persisted state to the provider", () => {
    let seen: { state: unknown; cancelled: boolean; disposed: boolean } | undefined;
    const provider = {
      resolveWebviewView(_view: unknown, context: { state: unknown }, token: { isCancellationRequested: boolean; onCancellationRequested(cb: () => void): { dispose(): void } }) {
        let disposed = false;
        token.onCancellationRequested(() => { disposed = true; });
        seen = { state: context.state, cancelled: token.isCancellationRequested, disposed };
      },
    };
    const fake = fakeWebviewView("test.view");
    resolveView(provider, fake, { keep: 1 });
    assert.deepEqual(seen, { state: { keep: 1 }, cancelled: false, disposed: false });
    const token = cancellationToken(true);
    assert.equal(token.isCancellationRequested, true);
    assert.equal(typeof token.onCancellationRequested(() => undefined).dispose, "function");
  });
});

describe("support/agentsViewFixtures", () => {
  it("builds the canonical rows and applies overrides", () => {
    assert.equal(agentRow().id, "agent:claude");
    assert.equal(agentRow({ label: "Other" }).label, "Other");
    assert.equal(liveSessionRow().source, "live");
    assert.equal(localSessionRow().source, "local");
    assert.equal(hintRow().commandHint, "schaltpult.grantAgentAccess");
    assert.equal(loadMoreRow().commandHint, "schaltpult.loadMoreSessions");
  });

  it("builds snapshots and finds rows, intents and actions", () => {
    assert.deepEqual(agentsSnapshot({ rev: 2, rows: [agentRow()] }), {
      rev: 2, rows: [agentRow()], focusedRowId: null,
    });
    assert.equal(agentsSnapshotAt(3, [agentRow()], "agent:claude").focusedRowId, "agent:claude");
    assert.equal(agentsSnapshotAt(3, [], null, { permittedActions: ["refresh"] }).permittedActions?.[0], "refresh");

    const root = new Element("div");
    const row = new Element("div");
    row.dataset.rowId = "row-1";
    const btn = new Element("button");
    btn.className = "icon-btn";
    btn.setAttribute("aria-label", "Refresh Sessions");
    row.appendChild(btn);
    root.appendChild(row);
    assert.equal(rowById(root, "row-1"), row);
    assert.deepEqual(actionLabels(root, "row-1"), ["Refresh Sessions"]);
    assert.throws(() => rowById(root, "missing"), /missing/);
    assert.deepEqual(intentsSent({ sent: [{ command: "a" }, { command: "b" }, { command: "a" }] }, "a"), [
      { command: "a" }, { command: "a" },
    ]);
  });
});

describe("support/attentionWorld", () => {
  it("defaults to the ok presenter and offers a toast with one resolver", async () => {
    const world = attentionWorld();
    world.pending("a", 2);
    world.ctl.evaluate();
    assert.equal(world.shown.length, 1);
    assert.match(world.shown[0]!.message, /2 requests/);
    assert.equal(world.outstanding(), 1);
    world.resolve(undefined);
    await new Promise((r) => setImmediate(r));
    assert.equal(world.outstanding(), 0);
    assert.deepEqual(world.logs, []);
  });

  it("supports absent/throw presenters, access and cancelResult overrides", () => {
    const absent = attentionWorld({ presenter: "absent" });
    absent.pending("a", 1);
    absent.ctl.evaluate();
    assert.equal(absent.shown.length, 0);
    assert.equal(absent.outstanding(), 0);

    const throwing = attentionWorld({ presenter: "throw" });
    throwing.pending("a", 1);
    throwing.ctl.evaluate();
    assert.equal(throwing.errors.length, 1);

    const world = attentionWorld({ presenter: "absent" });
    world.access.a = "unavailable";
    world.cancelResult = () => false;
    world.pending("a", 1);
    world.ctl.evaluate();
    assert.equal(world.cancels.length, 0);
    world.cancelResult = () => true;
    world.ctl.evaluate();
    assert.equal(world.cancels.length, 1);
    assert.equal(world.cancels[0]!.chatId, "a");
  });

  it("observeOnly leaves discovery targets non-member; drop removes membership", () => {
    const world = attentionWorld({ member: false });
    world.observeOnly("discovery", { requests: 1 });
    world.ctl.evaluate();
    assert.equal(world.shown.length, 0);
    world.set("a", { requests: 1 });
    world.drop("a");
    assert.equal(world.chats.has("a"), false);
  });
});

describe("support/diagnosticsFeatureHarness", () => {
  it("boots the feature, builds typed entries/frames and restores document", () => {
    const previous = (globalThis as { document?: unknown }).document;
    const t = bootDiagnostics();
    try {
      t.feature.open();
      assert.deepEqual(t.sent.map((m) => m.command), ["diagnostics/read", "traffic/read"]);
      const entry = diagnosticEntry({ seq: 1, kind: "error", outcome: "failed", detail: "boom" });
      assert.equal(entry.seq, 1);
      assert.equal(entry.projectId, "p");
      t.feature.handleDiagnosticsMessage(diagnosticsFrame([entry]));
      assert.equal(t.entriesOf(t.drawerHome).length, 1);
      assert.equal(t.feature instanceof Object, true);
    } finally {
      t.restore();
    }
    assert.equal((globalThis as { document?: unknown }).document, previous);
  });
});

describe("support/panelCloseFixture and flows helpers", () => {
  it("builds a PanelCloseCtx with typed defaults and records a close", async () => {
    const coordinator = {
      pendingCloseChatId: () => undefined,
      requestClose: (): "confirm" => "confirm",
      settleCloseConfirmation: () => undefined,
    };
    const fixture = panelCloseFixture({
      chat: fakeChat({}),
      coordinator,
      draft: "unsent",
    });
    assert.equal(fixture.ctx.display.draftOf("c"), "unsent");
    assert.equal(fixture.ctx.focusedChatId(), "");
    assert.equal(fixture.closed(), 0);
    await fixture.close.closeChat("missing-chat");
    assert.equal(fixture.closed(), 0);
  });

  it("exposes the shared post predicates and lastAttachments over both input shapes", () => {
    const posts: Record<string, unknown>[] = [
      { t: "view", view: "welcome" },
      { t: "notice", code: "a" },
      { t: "interactions", chatId: "c1", interactions: [] },
      { t: "chat-attachments", chatId: "c1", attachments: [{ id: "a1", name: "a.txt" }] },
      { t: "view", view: "show-chat" },
    ];
    const h = { posts };
    assert.equal(postsOf(h, "notice").length, 1);
    assert.deepEqual(notices(h), [{ t: "notice", code: "a" }]);
    assert.equal(lastPost(h, (p) => p.t === "notice")?.code, "a");
    assert.equal(lastPost(h)?.t, "view");
    assert.equal(lastView(h)?.view, "show-chat");
    assert.deepEqual(lastInteractionsPost(h)?.interactions, []);
    assert.equal(lastAttachments(h, "c1").attachments[0]!.id, "a1");
    assert.equal(lastAttachments(posts, "c1").attachments[0]!.id, "a1");
    assert.deepEqual(lastAttachments(h, "missing"), {
      t: "chat-attachments", chatId: "missing", attachments: [],
    });
  });

  it("hangingPrompt never resolves; permitOnPrompt accepts a tool override", async () => {
    const hanging = hangingPrompt();
    const pending = hanging.prompt as () => Promise<unknown>;
    const result = await Promise.race([
      pending().then(() => "resolved"),
      new Promise((r) => { setTimeout(() => r("pending"), 5); }),
    ]);
    assert.equal(result, "pending");

    const answers: unknown[] = [];
    const script = permitOnPrompt([{ optionId: "allow", name: "Allow", kind: "allow_once" }], {
      toolCallId: "fixed", title: "Delete file",
    });
    let tool: unknown;
    const getMock = () => ({
      requestPermission: (params: { toolCall: unknown }) => {
        tool = params.toolCall;
        return Promise.resolve({ outcome: { outcome: "selected", optionId: "allow" } }).then((r) => {
          answers.push(r);
          return r;
        });
      },
    });
    const overrides = script.overrides(getMock as never);
    await overrides.prompt!();
    assert.deepEqual(tool, { toolCallId: "fixed", title: "Delete file", kind: "execute", status: "pending" });
    assert.equal(answers.length, 1);
  });

  it("trackedHostPanel cleans up every loaded harness", async () => {
    const tracked = trackedHostPanel();
    const h = tracked.load();
    await h.receive({ command: "welcome/click", name: "demo-agent" });
    assert.equal(tracked.harnesses.length, 1);
    await tracked.dispose();
    assert.equal(tracked.harnesses.length, 0);
    assert.equal(h.registry.all().length, 0);
  });
});
