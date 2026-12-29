// 06.3-06 Task 1 (§15.3 step 3 — PHASE TRACER): one card path through every
// layer — registry membership → coordinator snapshot → provider post →
// renderer card → activation → Chat display with ZERO aggregate-seam
// traffic (AO-05 slice). The provider loads compiled (dist-test) under the
// shared vscode stub; the host side is
// the REAL coordinator over registry/chatService fakes (coordinator-test
// style); the card leg boots the compiled overview bundle via fakeDom.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { overviewRenderer, serializeTree } from "./support/fakeDom.js";
import { sinkLog } from "./support/recordingLog.js";
import type { OverviewSnapshot } from "../src/agentOverview/contract.js";
import { resolveView, fakeWebviewView, type FakeWebviewView } from "./support/fakeWebviewView.js";
import { loadOverviewProvider, overviewProviderDeps, resolveOverviewView } from "./support/overviewProviderHarness.js";
import {
  createHostHarness,
  makeFakeChat as makeChat,
  type FakeChat,
  type Host,
} from "./support/overviewCoordinatorFakes.js";

function makeHost(): Host {
  return createHostHarness({ agentDisplayName: (agentName) => agentName });
}

// --- Provider loading (compiled, vscode-stubbed) ------------------------------

type ProviderModule = typeof import("../src/agentOverview/provider.js");



type FakeView = FakeWebviewView;

type ProviderDeps = Parameters<ProviderModule["createOverviewProvider"]>[0];

function providerDeps(host: Host, overrides: Partial<ProviderDeps> = {}): ProviderDeps {
  return overviewProviderDeps({
    extensionUri: { toString: () => "file:///ext" } as never,
    subscribe: (cb) => host.coordinator.subscribe(cb),
    snapshot: () => host.coordinator.snapshot(),
    openChatIds: () => host.registry.all().map((e) => e.chatId),
    restartOfferedChatIds: () => [],
    activate: () => undefined,
    childIdsByChat: () => host.coordinator.childIdsByChat(),
    childIntents: {
      select: (chatId, childId) => { host.coordinator.activateChild(chatId, childId); },
      toggleExpand: (chatId, childId) => { host.coordinator.toggleExpand(chatId, childId); },
      toggleIdleGroup: (chatId, childId) => { host.coordinator.toggleExpand(chatId, childId); },
      cancel: (chatId, childId) => { host.coordinator.cancelChildWork(chatId, childId); },
    },
    ...overrides,
  });
}

function loadProvider(host: Host, overrides: Partial<ProviderDeps> = {}) {
  return loadOverviewProvider(providerDeps(host, overrides));
}

/** Wire the real provider over the real coordinator host (extension.ts shape:
 * activate = coordinator §7.1 activation + Chat reveal). */
function makeOverview(host: Host): { fake: FakeView; reveals: string[]; logs: string[]; localUi: boolean[]; handle: ReturnType<ProviderModule["createOverviewProvider"]> } {
  const reveals: string[] = [];
  const logs: string[] = [];
  const localUi: boolean[] = [];
  const handle = loadProvider(host, {
    activate: (chatId) => {
      host.coordinator.activate(chatId);
      reveals.push(chatId);
    },
    setLocalUiOpen: (open) => localUi.push(open),
    log: sinkLog((line) => logs.push(line)),
  });
  const fake = resolveOverviewView(handle);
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

  it("readiness replays a fresh snapshot without clearing unread or rebuilding Chat DOM (AO-14, §11.2)", () => {
    const host = makeHost();
    const chatA = host.registerChat();
    const chatB = host.registerChat();
    const { fake } = makeOverview(host);
    host.coordinator.display().flagUnread(chatB, "item-1");
    const seamBefore = host.service.calls.length;
    const viewBefore = host.chatViewCalls.length;

    fake.receive({ command: "overview/ready" });

    const last = overviewPosts(fake).at(-1)!;
    assert.equal(last.cards.length, 2);
    // Merely seeing the card does not mark the transcript read (§8.1).
    assert.equal(host.coordinator.display().hasUnread(chatB), true);
    // No agent RPC replay and no Chat DOM rebuild crossed the seams.
    assert.equal(host.service.calls.length, seamBefore);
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

    resolveView(handle.provider, fake);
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

  it("malformed persisted view state is discarded and a fresh snapshot still replays (belt 2)", () => {
    const host = makeHost();
    host.registerChat();
    const handle = loadProvider(host);
    const fake = fakeWebviewView("schaltpult.overview.view");
    resolveView(handle.provider, fake, "garbage");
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

    const seamBefore = host.service.calls.length;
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
    assert.equal(host.service.calls.length, seamBefore);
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
      markUnread: (id: string) => calls.push(`mark-unread:${id}`),
      markAllRead: () => calls.push("mark-all-read"),
      cancelTurn: (id: string) => calls.push(`cancel-turn:${id}`),
      restartRequest: () => undefined,
      closeRequest: (id: string) => calls.push(`close-request:${id}`),
      closeConfirm: (id: string) => calls.push(`close-confirm:${id}`),
      closeCancel: (id: string) => calls.push(`close-cancel:${id}`),
    };
    const handle = loadProvider(host, {
      subscribe: () => () => undefined,
      openChatIds: () => [chatId],
      actions,
    });
    const fake = fakeWebviewView("schaltpult.overview.view");
    resolveView(handle.provider, fake);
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
    await send({ command: "overview/mark-all-read" });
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
      "mark-all-read",
    ]);
  });

  it("collapsed-view attention count rides the view description (§8.2 A2)", async () => {
    const host = makeHost();
    host.registerChat();
    const handle = loadProvider(host);
    const fake = fakeWebviewView("schaltpult.overview.view");
    resolveView(handle.provider, fake);
    assert.equal(fake.view.description, "", "no attention targets → no count");
    // flag unread + a pending permission turns the card needs-input → count 1
    const chatId = host.registry.all()[0].chatId;
    const seam = host.service.attached[0].makeView(chatId, "demo-agent", "/w");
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
    const chatId = host.registry.register("demo-agent", chat).chatId;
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
    const chatId = host.registry.register().chatId;
    const routed: { chatId: string; childId: string }[] = [];
    const handle = loadProvider(host, {
      openChatIds: () => [chatId],
      childIdsByChat: () => ({ [chatId]: ["ig:root"] }),
      childIntents: {
        select: () => undefined,
        toggleExpand: () => undefined,
        // Plan 04 lands the coordinator handler; the seam here is a spy that
        // records the routed (chatId, groupId) — validation already happened.
        toggleIdleGroup: (cid, gid) => { routed.push({ chatId: cid, childId: gid }); },
        cancel: () => undefined,
      },
    });
    const fake = fakeWebviewView("schaltpult.overview.view");
    resolveView(handle.provider, fake);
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
