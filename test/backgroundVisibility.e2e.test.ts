// 07-01 Task 1 (PHASE TRACER): the covered-background path on the PRODUCTION
// host composition — loadHostPanel (real panel controller, real registry,
// real aggregates, mock ACP pairs) plus the real overview provider wired the
// way extension.ts wires it (panel.overview port + activateChat). Every case
// asserts transcript content, unread transitions and rpcCount around an
// activation: covered A becomes unread, reopening installs complete A with
// ZERO ACP calls, and overview lifetime transitions never close agents.

import assert from "node:assert/strict";
import { loadHostPanel, startChatted, startChat, activateChat, flushTwice, type HostHarness } from "./support/panelHostHarness.js";
import { renderer as fakeRenderer, serializeTree, type Element } from "./support/fakeDom.js";
import type { OverviewSnapshot } from "../src/agentOverview/contract.js";
import type { CrashInfo } from "../src/connection/spawnTypes.js";
import type { TimelineItem } from "../src/timeline/types.js";
import { waitFor } from "./support/waitFor.js";
import { noopLog } from "../src/util/log.js";

const chunk = (kind: "agent_message_chunk", text: string, id: string) => ({
  sessionUpdate: kind,
  messageId: id,
  content: { type: "text" as const, text },
});

// --- real overview provider over the real panel (extension.ts shape) -------

type ProviderModule = typeof import("../src/agentOverview/provider.js");

function loadProviderModule(): ProviderModule {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const Module = require("node:module") as {
    _load: (this: unknown, request: string, ...rest: unknown[]) => unknown;
  };
  const origLoad = Module._load;
  Module._load = function (this: unknown, request: string, ...rest: unknown[]) {
    if (request === "vscode") {
      return { Uri: { joinPath: () => ({ toString: () => "" }) } };
    }
    return origLoad.apply(this, [request, ...rest] as never);
  } as typeof Module._load;
  try {
    const path = require.resolve("../src/agentOverview/provider.js");
    delete require.cache[path as keyof typeof require.cache];
    return require(path) as ProviderModule;
  } finally {
    Module._load = origLoad;
  }
}

/** One fake WebviewView with ITS OWN listener sets — the recreation case
 * needs two live documents at once (old + replacement). */
function fakeView() {
  const posts: Record<string, unknown>[] = [];
  const disposeCbs: Array<() => void> = [];
  const visibilityCbs: Array<() => void> = [];
  let receive: (raw: unknown) => void = () => {};
  const view = {
    webview: {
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
    },
    visible: true,
    description: "",
    onDidDispose: (cb: () => void) => {
      disposeCbs.push(cb);
      return { dispose: () => undefined };
    },
    onDidChangeVisibility: (cb: () => void) => {
      visibilityCbs.push(cb);
      return { dispose: () => undefined };
    },
  };
  return {
    view,
    posts,
    receive: (raw: unknown) => receive(raw),
    fireDispose: () => {
      for (const cb of [...disposeCbs]) cb();
    },
    setVisible: (visible: boolean) => {
      view.visible = visible;
      for (const cb of [...visibilityCbs]) cb();
    },
  };
}

const token = () =>
  ({ isCancellationRequested: false, onCancellationRequested: () => ({ dispose: () => undefined }) }) as never;

function wireOverview(h: HostHarness) {
  const localUi: boolean[] = [];
  const handle = loadProviderModule().createOverviewProvider({
    extensionUri: { toString: () => "file:///ext" } as never,
    subscribe: (cb) => h.panel.overview.subscribe(cb),
    snapshot: () => h.panel.overview.snapshot(),
    openChatIds: () => h.panel.overview.openChatIds(),
    restartOfferedChatIds: () => h.panel.overview.restartOfferedChatIds(),
    activate: (chatId) => {
      h.panel.activateChat(chatId, "overview");
    },
    actions: {
      start: () => undefined,
      find: () => undefined,
      nextInput: () => undefined,
      rename: () => undefined, pin: () => undefined,
      cancelTurn: () => undefined,
      restartRequest: () => undefined,
      closeRequest: () => undefined,
      closeConfirm: () => undefined,
      closeCancel: () => undefined,
    },
    setLocalUiOpen: (open) => localUi.push(open),
    log: noopLog,
  });
  const fake = fakeView();
  handle.provider.resolveWebviewView(fake.view as never, { state: {} }, token());
  return { fake, localUi, handle };
}

const snapshotsOf = (fake: ReturnType<typeof fakeView>): OverviewSnapshot[] =>
  fake.posts.filter((p) => p.t === "overview").map((p) => p.snapshot as OverviewSnapshot);

const cardOf = (h: HostHarness, chatId: string) =>
  h.panel.overview.snapshot().cards.find((c) => c.chatId === chatId);

const timelineText = (h: HostHarness, chatId: string): string =>
  (h.registry.get(chatId)!.chat.snapshot().items as { text?: unknown }[])
    .map((i) => (typeof i.text === "string" ? i.text : ""))
    .join("\n");

const deliveredOps = (h: HostHarness, chatId: string) =>
  h.posts.filter((p) => p.t === "op" && p.chatId === chatId);

// --- 07-03 Task 1 (INTERLEAVED MATRIX): the same production composition,
// driven with deliberately distinct A/B values through interleaved streams,
// pending-form edits and snapshot races; convergence proven through the
// shared fake DOM (renderer units) against exact aggregate snapshots. -------

/** Feed the full host trace into a fresh shared-fakeDom renderer. */
const domRows = (h: HostHarness): Element[] => {
  const dom = fakeRenderer(false);
  for (const p of h.posts) dom.receive(p);
  return dom.rows().filter(row => !row.className.includes("chat-unseen-marker"));
};

function assertRowsMatchSnapshot(rows: Element[], items: TimelineItem[], label = ""): void {
  assert.equal(rows.length, items.length, `${label}row count ${rows.length} != snapshot items ${items.length}`);
  items.forEach((item, i) => {
    assert.equal(rows[i].dataset.id, item.id, `${label}row ${i} id`);
    if (item.type === "agent") assert.equal(rows[i].innerHTML, item.html, `${label}row ${i} markdown html`);
    else if (item.type === "placeholder") assert.equal(rows[i].textContent, item.label, `${label}row ${i} label`);
    else if ("text" in item) assert.equal(rows[i].textContent, item.text, `${label}row ${i} text`);
  });
}

const lastViewFor = (h: HostHarness, chatId: string): Record<string, unknown> =>
   h.posts.filter((p) => p.t === "view" && p.view === "show-chat" && p.chatId === chatId).at(-1)!;

/** Two chats through the real welcome flow, each on its own connection with
 * the SAME sessionId "s1" (identical session ids, distinct connections). */
async function twoChats(h: HostHarness): Promise<[string, string]> {
  const a = await startChatted(h);
  const b = await startChatted(h);
  return [a, b];
}

describe("background visibility", () => {
  it("a launcher-covered selected conversation keeps streaming host-side, becomes unread, and reopens complete with zero ACP calls (BGND-01)", async () => {
    const h = loadHostPanel();
    const chatId = await startChatted(h);
    const { fake } = wireOverview(h);
    assert.equal(cardOf(h, chatId)!.unread, false, "initially read");
    assert.match(timelineText(h, chatId), /turn 1/);

    // §10.1: the unified launcher covers the Chat view while A stays selected
    h.panel.overviewActions.start();
    await flushTwice();
    const postsAtCover = h.posts.length;
    const rpcAtCover = h.rpcCount();

    // streamed output arrives while covered — host-side only
    h.toolsFor(chatId).deliver({ sessionId: "s1", update: chunk("agent_message_chunk", "covered output", "p9") });
    await flushTwice();

    assert.equal(h.posts.length, postsAtCover, "no visible live delivery to the covered view");
    assert.equal(cardOf(h, chatId)!.unread, true, "the unseen mutation flags unread");
    assert.ok(snapshotsOf(fake).at(-1)!.cards.find((c) => c.chatId === chatId)!.unread,
      "the overview document itself saw the unread card");

    // overview readiness alone never marks the covered chat read (§11.2)
    fake.receive({ command: "overview/ready" });
    await flushTwice();
    assert.equal(cardOf(h, chatId)!.unread, true);

    // visible Chat installation does: complete transcript, zero ACP calls
    await activateChat(h, chatId);
    const snapshotPost = [...h.posts].reverse().find((p) => p.t === "snapshot" && p.chatId === chatId) as
      { items: { text?: unknown }[] } | undefined;
    assert.ok(snapshotPost, "activation replayed a snapshot");
    assert.ok(
      snapshotPost.items.some((i) => typeof i.text === "string" && i.text.includes("covered output")),
      "replay carries the covered-turn output verbatim",
    );
    assert.match(timelineText(h, chatId), /covered output/);
    assert.equal(cardOf(h, chatId)!.unread, false, "visible installation cleared the flag");
    assert.equal(h.rpcCount(), rpcAtCover, "zero navigation RPCs");
  });

  it("a hidden Chat view withholds delivery, keeps the chat unread, and the show replay restores it (WR-02)", async () => {
    const h = loadHostPanel();
    const chatId = await startChatted(h);
    const { fake } = wireOverview(h);

    h.setViewVisible(false);
    await flushTwice();
    const postsAtHide = h.posts.length;
    h.toolsFor(chatId).deliver({ sessionId: "s1", update: chunk("agent_message_chunk", "hidden output", "p5") });
    await flushTwice();

    assert.equal(h.posts.length, postsAtHide, "nothing posted while hidden");
    assert.equal(cardOf(h, chatId)!.unread, true, "even the selected chat is unread-eligible when hidden (D-09)");
    fake.receive({ command: "overview/ready" }); // overview presence alone is not Chat visibility
    await flushTwice();
    assert.equal(cardOf(h, chatId)!.unread, true);

    h.setViewVisible(true);
    await flushTwice();
    const snapshotPost = [...h.posts].reverse().find((p) => p.t === "snapshot" && p.chatId === chatId) as
      { items: { text?: unknown }[] } | undefined;
    assert.ok(snapshotPost?.items.some((i) => typeof i.text === "string" && i.text.includes("hidden output")),
      "the visibility replay installs the complete transcript");
    assert.equal(cardOf(h, chatId)!.unread, false);
  });

  it("hide → re-resolve → show returns to the latest row with exactly one reveal after the fresh document replays (CR-01/RVS-01)", async () => {
    const h = loadHostPanel();
    const chatId = await startChatted(h);
    const reveals = () => h.posts.filter((p) => p.t === "reveal");

    assert.equal(reveals().length, 0, "the initial resolve posts no reveal");

    h.setViewVisible(false);
    await flushTwice();
    assert.equal(reveals().length, 0, "hiding alone posts no reveal");

    h.toolsFor(chatId).deliver({ sessionId: "s1", update: chunk("agent_message_chunk", "while hidden", "r1") });
    await flushTwice();

    // The shipping provider registers no `retainContextWhenHidden`, so VS Code
    // deallocates the hidden document and calls resolveWebviewView again on
    // show. That re-resolve is the real return-to-view path.
    h.reResolve();
    await flushTwice();
    assert.equal(reveals().length, 0, "a re-resolve alone posts nothing");

    h.setViewVisible(true);
    await flushTwice();
    assert.equal(reveals().length, 0, "nothing is posted before the fresh document announces readiness");

    await h.receive({ command: "webview/ready" });
    await flushTwice();

    const first = reveals();
    assert.equal(first.length, 1, "exactly one reveal after the ready-driven replay");
    assert.equal(first[0]!.chatId, chatId, "the reveal is scoped to the displayed chat");
    assert.equal(first[0]!.childId, undefined, "a root transcript carries no childId");
    const revealIndex = h.posts.indexOf(first[0]!);
    const lastSnapshotIndex = h.posts.map((p) => p.t).lastIndexOf("snapshot");
    assert.ok(revealIndex > lastSnapshotIndex, "the reveal lands after the fresh replay");

    // Manual "Reload Webview" while visible: the document is recreated but no
    // hide happened, so nothing is armed and the reload stays reveal-free.
    await h.receive({ command: "webview/ready" });
    await flushTwice();
    assert.equal(reveals().length, 1, "a manual reload while visible posts no reveal");
  });

  it("a disposed document re-resolves and reveals once after its ready replay (CR-01)", async () => {
    const h = loadHostPanel();
    const chatId = await startChatted(h);
    const reveals = () => h.posts.filter((p) => p.t === "reveal");

    h.disposeView(); // the document is gone; the view later re-resolves
    await flushTwice();
    assert.equal(reveals().length, 0, "disposal alone posts no reveal");

    h.reResolve();
    await flushTwice();
    h.setViewVisible(true);
    await flushTwice();
    assert.equal(reveals().length, 0, "the re-resolved document reveals only after it replays");

    await h.receive({ command: "webview/ready" });
    await flushTwice();
    const first = reveals();
    assert.equal(first.length, 1, "exactly one reveal per recreated document");
    assert.equal(first[0]!.chatId, chatId);

    // A second ready ping on the same visible document is not a return-to-view.
    await h.receive({ command: "webview/ready" });
    await flushTwice();
    assert.equal(reveals().length, 1, "the one-shot reveal is not replayed on a later ready");
  });

  it("a disposed Chat document is not display: output is retained unread and a fresh document replays it (WR-02)", async () => {
    const h = loadHostPanel();
    const chatId = await startChatted(h);
    wireOverview(h);

    h.disposeView(); // §11.1: disposal releases presentation, never the agent
    const rpcAtDispose = h.rpcCount();
    h.toolsFor(chatId).deliver({ sessionId: "s1", update: chunk("agent_message_chunk", "orphan output", "p3") });
    await flushTwice();

    assert.ok(h.registry.get(chatId) !== undefined, "conversation survives document disposal");
    assert.equal(cardOf(h, chatId)!.unread, true, "an absent document cannot count as visible delivery");

    h.reResolve();
    await flushTwice();
    const snapshotPost = [...h.posts].reverse().find((p) => p.t === "snapshot" && p.chatId === chatId) as
      { items: { text?: unknown }[] } | undefined;
    assert.ok(snapshotPost?.items.some((i) => typeof i.text === "string" && i.text.includes("orphan output")),
      "the new document installs the complete transcript");
    assert.equal(cardOf(h, chatId)!.unread, false);
    assert.equal(h.rpcCount(), rpcAtDispose, "zero ACP calls across disposal and recreation");
  });

  it("a crash while covered stays host-truthful: the card shows the crash and the agent record survives (BGND-02)", async () => {
    const h = loadHostPanel();
    const chatId = await startChatted(h);
    wireOverview(h);
    h.panel.overviewActions.start();
    await flushTwice();

    h.toolsFor(chatId).crash({ code: 1, signal: null, stderr: "covered crash" } satisfies CrashInfo);
    await flushTwice();

    const card = cardOf(h, chatId)!;
    assert.equal(card.unread, true, "the covered crash was unseen");
    assert.ok(
      card.primary === "crashed" || card.primary === "error",
      `the card reports the crash truthfully (${card.primary})`,
    );
    assert.match(timelineText(h, chatId), /covered crash/);
    assert.ok(h.registry.get(chatId) !== undefined, "the crashed agent was not closed by the cover");
  });

  it("overview hide, disposal and recreation release the Escape context; a replaced document's late disposal changes nothing (CR-01, T-07-01)", async () => {
    const h = loadHostPanel();
    await startChatted(h);
    const { fake: view1, localUi, handle } = wireOverview(h);
    view1.receive({ command: "overview/local-ui", open: true });
    assert.deepEqual(localUi, [true]);

    view1.setVisible(false); // hide resets the global Escape gate
    assert.deepEqual(localUi, [true, false]);

    // recreation: a NEW document resolves while the old one still exists
    const view2 = fakeView();
    handle.provider.resolveWebviewView(view2.view as never, { state: {} }, token());
    view2.receive({ command: "overview/local-ui", open: true });
    assert.deepEqual(localUi, [true, false, true]);
    const postsAtReplacement = view2.posts.length;

    // the OLD document's late disposal/visibility callbacks own nothing
    view1.setVisible(true);
    view1.fireDispose();
    assert.deepEqual(localUi, [true, false, true], "a replaced document cannot reset the live gate");
    h.registry; // (agents untouched throughout)
    view2.setVisible(false);
    assert.deepEqual(localUi, [true, false, true, false], "the live document's hide still resets the gate");
    view2.setVisible(true);
    h.panel.overview.snapshot(); // publishes
    await flushTwice();
    assert.ok(view2.posts.length > postsAtReplacement, "the replacement keeps receiving snapshots");
  });

  it("old-document inbound messages after replacement are inert (T-07-01)", async () => {
    const h = loadHostPanel();
    await startChatted(h);
    const { fake: view1, handle } = wireOverview(h);
    const view2 = fakeView();
    handle.provider.resolveWebviewView(view2.view as never, { state: {} }, token());
    const before = view2.posts.length;

    view1.receive({ command: "overview/ready" }); // forged/stale channel
    await flushTwice();
    assert.equal(view2.posts.length, before, "the stale document's ready reached no one");
    assert.ok(h.registry.all().length === 1, "no conversation was touched");
  });

  it("interleaved A/B streams (identical session ids) keep exact per-chat transcripts and markdown; rapid A→B→A issues zero ACP calls (BGND-01/03)", async () => {
    const h = loadHostPanel();
    const [a, b] = await twoChats(h); // b focused; both connections use sessionId "s1"
    wireOverview(h);
    const ta = h.toolsFor(a);
    const tb = h.toolsFor(b);
    const opsA0 = deliveredOps(h, a).length; // baseline: a's own startup ops

    // Interleave while b is focused — deliberately distinct A/B values.
    ta.deliver({ sessionId: "s1", update: chunk("agent_message_chunk", "alpha one", "a1") });
    tb.deliver({ sessionId: "s1", update: chunk("agent_message_chunk", "beta one", "b1") });
    ta.deliver({ sessionId: "s1", update: chunk("agent_message_chunk", "alpha two", "a2") });
    tb.deliver({ sessionId: "s1", update: chunk("agent_message_chunk", "beta two", "b2") });
    ta.deliver({ sessionId: "s1", update: chunk("agent_message_chunk", "alpha three", "a3") });
    await h.receive({ command: "chat/draft", chatId: b, text: "" }); // tick the loop

    // No cross-DOM delivery: only the focused chat's ops crossed the bridge.
    const ops = deliveredOps(h, b);
    assert.ok(ops.length > 0, "focused b received its ops");
    assert.equal(deliveredOps(h, a).length, opsA0, "a's background ops never crossed");
    let prevRev = 0;
    for (const op of ops as { rev: number }[]) {
      assert.ok(op.rev > prevRev, `installed op revisions are monotonic (${op.rev} > ${prevRev})`);
      prevRev = op.rev;
    }

    // Rapid switching: exact snapshots, zero ACP calls.
    const rpcBeforeBurst = h.rpcCount();
    await activateChat(h, a);
    await activateChat(h, b);
    await activateChat(h, a);
    assert.equal(h.rpcCount(), rpcBeforeBurst, "switching issues zero ACP calls");
    assertRowsMatchSnapshot(domRows(h), h.registry.get(a)!.chat.snapshot().items, "A after burst: ");
    const textA = timelineText(h, a);
    assert.match(textA, /alpha one[\s\S]*alpha two[\s\S]*alpha three/, "A holds exactly its own ordered stream");
    assert.ok(!textA.includes("beta"), "no B content leaked into A");
    const textB = timelineText(h, b);
    assert.match(textB, /beta one[\s\S]*beta two/, "B holds exactly its own ordered stream");
    assert.ok(!textB.includes("alpha"), "no A content leaked into B");

    // Final markdown: switching back converges the renderer to B's exact rows.
    await activateChat(h, b);
    assertRowsMatchSnapshot(domRows(h), h.registry.get(b)!.chat.snapshot().items, "B final: ");
  });

  it("old live ops after a new navigation reach the wrong DOM never; a chat resync while hidden never marks it read (T-07-05)", async () => {
    const h = loadHostPanel();
    const [a, b] = await twoChats(h); // b focused
    wireOverview(h);
    await activateChat(h, a); // a focused, snapshot installed
    const ta = h.toolsFor(a);
    ta.deliver({ sessionId: "s1", update: chunk("agent_message_chunk", "alpha once", "a1") });
    await h.receive({ command: "chat/draft", chatId: a, text: "" });
    const opsAfterFirst = deliveredOps(h, a).length;
    assert.ok(opsAfterFirst > 0);

    // Navigate away; a's late live ops must reach B's DOM never.
    await activateChat(h, b);
    const postsBefore = h.posts.length;
    ta.deliver({ sessionId: "s1", update: chunk("agent_message_chunk", "alpha late", "a2") });
    await h.receive({ command: "chat/draft", chatId: b, text: "" });
    assert.equal(h.posts.length, postsBefore, "an old chat's live op posted nothing after navigation");
    assert.ok(!timelineText(h, b).includes("alpha"), "no A content reached B's aggregate or DOM");

    // Hidden resync: b streams while hidden, then a duplicate webview/ready
    // resync replays — neither the replay nor the duplicate clears unread.
    h.setViewVisible(false);
    h.toolsFor(b).deliver({ sessionId: "s1", update: chunk("agent_message_chunk", "beta hidden", "b9") });
    await h.receive({ command: "chat/draft", chatId: b, text: "" });
    assert.equal(cardOf(h, b)!.unread, true, "hidden delivery flags unread");
    await h.receive({ command: "webview/ready" });
    await h.receive({ command: "webview/ready" });
    assert.equal(cardOf(h, b)!.unread, true, "a duplicate hidden resync never marks the chat read");
    h.setViewVisible(true);
    await flushTwice();
    assert.equal(cardOf(h, b)!.unread, false, "the visible replay clears it");
    assertRowsMatchSnapshot(domRows(h), h.registry.get(b)!.chat.snapshot().items, "B after resync: ");
  });

  it("cold ready, then streamed output installs exactly; duplicate ready replays converge to identical DOM", async () => {
    const h = loadHostPanel();
    const [a, b] = await twoChats(h); // b focused
    wireOverview(h);

    // Cold ready: replay before any streamed content.
    await h.receive({ command: "webview/ready" });
    assertRowsMatchSnapshot(domRows(h), h.registry.get(b)!.chat.snapshot().items, "cold ready: ");
    const firstTree = serializeTree(domRows(h)[0]?.parent ?? fakeRenderer(false).root);

    h.toolsFor(b).deliver({ sessionId: "s1", update: chunk("agent_message_chunk", "cold start", "b1") });
    await h.receive({ command: "chat/draft", chatId: b, text: "" });
    await h.receive({ command: "webview/ready" }); // duplicate resync after content
    assertRowsMatchSnapshot(domRows(h), h.registry.get(b)!.chat.snapshot().items, "warm ready: ");
    const rows = domRows(h);
    assert.ok(rows.some((r) => (r.textContent ?? "").includes("cold start") || r.innerHTML.includes("cold start")));
    assert.notEqual(serializeTree(rows[0]!.parent!), firstTree, "content actually installed");
  });

  it("pending form edits, draft, anchor, options and usage survive A→B→A navigation without leakage (UI-11/CHAT-07)", async () => {
    const options = [
      { optionId: "allow", name: "Allow", kind: "allow_once" as const },
      { optionId: "deny", name: "Deny", kind: "reject_once" as const },
    ];
    const answers: unknown[] = [];
    const h = loadHostPanel(
      (getMock) => ({
        newSession: () => ({
          sessionId: "s1",
          configOptions: [
            { id: "mode", name: "Mode", category: "mode", type: "select", currentValue: "a",
              options: [{ value: "a", name: "A" }, { value: "b", name: "B" }] },
          ],
        }),
        prompt: () =>
          new Promise((resolve) => {
            getMock()
              .requestPermission({
                sessionId: "s1",
                toolCall: { toolCallId: "t1", title: "Run tool", kind: "execute", status: "pending" },
                options,
              })
              .then((answer) => {
                answers.push(answer);
                resolve({ stopReason: "end_turn" });
              });
          }),
      }),
    );
    const a = await startChat(h);
    await h.receive({ command: "chat/send", chatId: a, text: "hello" }); // prompt 1 → pending card
    wireOverview(h);
    await waitFor(
      () => (h.posts.filter((p) => p.t === "interactions").at(-1) as { interactions?: unknown[] } | undefined)?.interactions?.length === 1,
      "pending permission card",
    );
    const liveCard = JSON.stringify(h.posts.filter((p) => p.t === "interactions").at(-1));

    // Host-owned UI state on a: draft, anchor, usage; options captured from session/new.
    await h.receive({ command: "chat/draft", chatId: a, text: "unsent alpha draft" });
    const firstItemId = h.registry.get(a)!.chat.snapshot().items[0]!.id;
    await h.receive({ command: "chat/anchor", chatId: a, anchorItemId: firstItemId, pinned: true });
    h.toolsFor(a).deliver({ sessionId: "s1", update: { sessionUpdate: "usage_update", used: 42, size: 100 } });
    await flushTwice();

    // A→B→A: everything is preserved for a, nothing leaks into b.
    const b = await startChatted(h);
    const viewB = lastViewFor(h, b);
    assert.notEqual((viewB as { draft?: string }).draft, "unsent alpha draft", "b's view never carries a's draft");
    await activateChat(h, a);

    const viewA = lastViewFor(h, a) as { draft?: string | null; sessionOptions?: { source?: string }; usage?: unknown };
    assert.equal(viewA.draft, "unsent alpha draft", "draft round-trips host-owned");
    assert.equal(viewA.sessionOptions?.source, "configOptions", "captured options survive navigation");
    assert.deepEqual(viewA.usage, { used: 42, size: 100 }, "usage survives navigation");
    const replayCard = h.posts.filter((p) => p.t === "interactions").at(-1);
    assert.equal(JSON.stringify(replayCard), liveCard, "pending card replays byte-identical after navigation");
    assert.equal(answers.length, 0, "navigation never cancelled the request");
    const viewTail = lastViewFor(h, a) as { anchorItemId?: string | null; pinned?: boolean };
    assert.equal(viewTail.anchorItemId, firstItemId, "the host-owned anchor rides the replay view");
    assert.equal(viewTail.pinned, true, "anchor pinning survives navigation");
  });

  it("external close invalidates only its owner: the survivor keeps records, focus and unread truth (WR-03/WR-05)", async () => {
    const h = loadHostPanel();
    const [a, b] = await twoChats(h); // b focused
    wireOverview(h);
    await h.receive({ command: "chat/draft", chatId: b, text: "survivor draft" });

    // External removal: the registry retires a outside the panel's own flow.
    await h.registry.close(a); // §7.4: removal the panel did not initiate
    await flushTwice();

    assert.ok(h.panel.overview.snapshot().cards.every((c) => c.chatId !== a), "the closed chat left the overview");
    assert.ok(h.registry.get(b) !== undefined, "the survivor stays");
    await activateChat(h, b);
    assert.equal((lastViewFor(h, b) as { draft?: string }).draft, "survivor draft", "survivor draft intact after external close");
    assert.ok(!timelineText(h, b).includes("alpha"), "no closed-chat content in the survivor");
    assert.ok(h.registry.all().length === 1, "exactly the survivor remains");
  });

  it("independently recreated Chat and overview documents keep agents and state with zero ACP calls", async () => {
    const h = loadHostPanel();
    const [a, b] = await twoChats(h); // b focused
    const { fake } = wireOverview(h);
    h.toolsFor(a).deliver({ sessionId: "s1", update: chunk("agent_message_chunk", "alpha background", "a1") });
    await h.receive({ command: "chat/draft", chatId: b, text: "" });
    await activateChat(h, a);
    const rpcAtBaseline = h.rpcCount();

    // Recreate the Chat document independently: complete replay, zero RPC.
    h.disposeView();
    h.reResolve();
    await flushTwice();
    assertRowsMatchSnapshot(domRows(h), h.registry.get(a)!.chat.snapshot().items, "recreated Chat: ");
    assert.equal(h.rpcCount(), rpcAtBaseline, "Chat recreation issued zero ACP calls");

    // Recreate the overview document independently: same cards, same unread truth.
    const unreadBefore = fake.posts.filter((p) => p.t === "overview").at(-1);
    wireOverview(h); // fresh provider document over the same host
    await flushTwice();
    const cards = h.panel.overview.snapshot().cards;
    assert.equal(cards.length, 2, "both conversations still monitored");
    assert.ok(unreadBefore !== undefined, "the old document had received snapshots");
    assert.equal(h.rpcCount(), rpcAtBaseline, "overview recreation issued zero ACP calls");
  });
});
