import { cancelCapturedTurn } from "./support/capturedCancel.js";
import assert from "node:assert/strict";
import { PANEL_LOG_PREFIX } from "../src/vscode/panelLog.js";
import type { SessionUpdate } from "@agentclientprotocol/sdk/unstable";
import type { TimelineItem } from "../src/timeline/types.js";
import { makeTreeFixture, permissionRequest, textChunk, waitFor } from "./support/sessionTreeHarness.js";
import type { RequestPermissionRequest } from "@agentclientprotocol/sdk/unstable";
import { createMockAgent, DEFAULT_INITIALIZE_RESPONSE } from "./mocks/agent.js";
import { attachFiles, loadHostPanel, startChat, flushTwice, waitForValue, waitUntil } from "./support/panelHostHarness.js";
import { renderer, type Element } from "./support/fakeDom.js";

describe("session tree routing e2e (19-01)", () => {

  it("root updates before/between/after child frames keep reducing into the root timeline (no misrouting)", async () => {
    const f = makeTreeFixture();
    try {
      await f.chat.start();
      await f.chat.prompt("root turn");
      f.mock.emitSessionUpdate("s1", textChunk("root-a"));
      await waitFor(() => f.chat.snapshot().items.some((i) => i.type === "agent" && i.text === "root-a"), "root-a");
      f.mock.announceSubagent("s1", "child-1");
      await waitFor(() => f.chat.childNodes().length === 1, "child node");
      f.mock.sendChildUpdate("child-1", textChunk("child-1"));
      await waitFor(
        () => f.chat.childNodes()[0]!.snapshot().items.some((i) => i.type === "agent" && i.text === "child-1"),
        "child item",
      );
      f.mock.emitSessionUpdate("s1", textChunk("root-b"));
      await waitFor(() => f.chat.snapshot().items.some((i) => i.type === "agent" && i.text === "root-b"), "root-b");
      const snapshot = f.chat.snapshot().items;
      assert.equal(snapshot.some((i) => "text" in i && i.text === "child-1"), false, "child content must never reach the root timeline");
      const childItems = f.chat.childNodes()[0]!.snapshot().items;
      assert.equal(childItems.some((i) => "text" in i && (i.text === "root-a" || i.text === "root-b")), false, "root content must never reach the child timeline");
    } finally {
      await f.dispose();
    }
  });

  it("19-02: root → child → grandchild announcements build one correctly nested tree (ASSOC-01/04)", async () => {
    const f = makeTreeFixture();
    try {
      await f.chat.start();
      await f.chat.prompt("root turn");
      f.mock.announceSubagent("s1", "child-1");
      await waitFor(() => f.chat.childNodes().length === 1, "child");
      f.mock.announceSubagent("child-1", "grandchild-1");
      await waitFor(() => f.chat.childNodes().length === 2, "grandchild");
      f.mock.sendChildUpdate("grandchild-1", textChunk("deep work"));
      await waitFor(
        () => f.chat.childNodes().some((c) => c.snapshot().items.some((i) => i.type === "agent" && i.text === "deep work")),
        "grandchild content in its own timeline",
      );
      assert.equal(f.chat.snapshot().items.some((i) => "text" in i && i.text === "deep work"), false);
      assert.equal(f.chat.childNodes().filter((c) => c.childSessionId === "grandchild-1").length, 1);
    } finally {
      await f.dispose();
    }
  });

  it("19-02: a reparent attempt is diagnosed with the tree intact — nothing enters the root timeline", async () => {
    const f = makeTreeFixture();
    try {
      await f.chat.start();
      await f.chat.prompt("root turn");
      f.mock.announceSubagent("s1", "child-1", { title: "one" });
      await waitFor(() => f.chat.childNodes().length === 1, "child");
      f.mock.announceSubagent("child-1", "grandchild-1");
      await waitFor(() => f.chat.childNodes().length === 2, "grandchild");
      const before = f.chat.childNodes().map((c) => [c.childId, c.childSessionId]);
      // Reparent: child-1 re-announced under its own grandchild.
      f.mock.announceSubagent("grandchild-1", "child-1");
      await waitFor(() => (f.chat.treeDiagnostics()["malformed-association"]?.count ?? 0) >= 1, "reparent diagnostic");
      assert.deepEqual(f.chat.childNodes().map((c) => [c.childId, c.childSessionId]), before, "tree unchanged by the rejected op");
      assert.equal(f.chat.snapshot().items.some((i) => i.type !== "user" && i.type !== "notice"), false, "no diagnostic content in the root timeline");
    } finally {
      await f.dispose();
    }
  });

  it("19-02: unannounced child session/update traffic is diagnosed, never attached to the root timeline", async () => {
    const f = makeTreeFixture();
    try {
      await f.chat.start();
      await f.chat.prompt("root turn");
      const itemsBefore = f.chat.snapshot().items.length;
      f.mock.emitSessionUpdate("ghost-session", textChunk("phantom"));
      await waitFor(() => (f.chat.treeDiagnostics()["unannounced-traffic"]?.count ?? 0) >= 1, "unannounced diagnostic");
      assert.equal(f.chat.snapshot().items.length, itemsBefore, "root timeline untouched by unannounced traffic");
      assert.equal(f.chat.childNodes().length, 0);
    } finally {
      await f.dispose();
    }
  });
});

// --- child cancellation e2e (20-03, AC-11) -------------------------------------

describe("child cancellation e2e (20-03, AC-11)", () => {
  it("a racing ordinary completion keeps its actual stop reason; later running work cancels again under a fresh grant", async () => {
    const f = makeTreeFixture(undefined, "cancel-e2e-2");
    try {
      await f.chat.start();
      await f.chat.prompt("root turn");
      f.mock.announceSubagent("s1", "child-1", { state: { state: "running" }, capabilities: { cancel: {} } });
      await waitFor(() => f.chat.childNodes().length === 1, "child announced");
      assert.equal(f.chat.cancelChildWork("c1").kind, "sent");
      // The child races to an ordinary completion — requested ≠ confirmed.
      f.mock.announceSubagent("s1", "child-1", { state: { state: "idle", stopReason: "end_turn" } });
      await waitFor(() => f.chat.childNodes()[0]!.cancelPending() === false, "flag cleared by the authoritative idle");
      assert.equal(f.mock.received.cancel.length, 1);
      // Later observed work: exactly one new send under the fresh grant.
      f.mock.announceSubagent("s1", "child-1", { state: { state: "running" } });
      await waitFor(() => f.chat.cancelChildWork("c1").kind === "sent", "fresh episode authorizes");
      await waitFor(() => f.mock.received.cancel.length === 2, "second wire cancel");
      assert.deepEqual(f.mock.received.cancel, [{ sessionId: "child-1" }, { sessionId: "child-1" }]);
    } finally {
      await f.dispose();
    }
  });
});

// --- ancestor cancellation e2e (20-05, AC-12) ----------------------------------

describe("ancestor cancellation e2e (20-05, AC-12)", () => {
  const permission = permissionRequest("child-1", "t1");

  it("cancelling the root turn never cascades: zero descendant cancels on the wire, cancelled child settles once, background sibling retains and streams", async () => {
    const mock = createMockAgent({ prompt: () => new Promise(() => {}) }); // running root turn
    const f = makeTreeFixture(mock, "anc-root");
    try {
      await f.chat.start();
      void f.chat.prompt("root turn").catch(() => {});
      await waitFor(() => f.mock.received.prompt.length === 1, "root prompt sent");
      f.mock.announceSubagent("s1", "child-1", { state: { state: "running" }, capabilities: { cancel: {} } });
      f.mock.announceSubagent("s1", "child-2", { state: { state: "running" }, capabilities: { cancel: {} } });
      await waitFor(() => f.chat.childNodes().length === 2, "two children");
      // child-1 holds a pending request; child-2 is a still-running background child.
      const permissionP = f.mock.requestPermission(permission);
      const backgroundP = f.mock.requestPermission({ ...permission, sessionId: "child-2", toolCall: { toolCallId: "t2", title: "Bg" } });
      await waitFor(() => f.chat.pendingInteractions().length === 2, "two descendant cards");
      // Cancel the ROOT turn — the wire must show the root sessionId only.
      await cancelCapturedTurn(f.chat);
      await waitFor(() => f.mock.received.cancel.length === 1, "root cancel frame");
      assert.deepEqual(f.mock.received.cancel, [{ sessionId: "s1" }], "zero descendant session/cancel frames");
      // The child's card is still answerable — the agent decides (AC-12).
      const card1 = f.chat.pendingInteractions().find((c) => c.child?.childSessionId === "child-1")!;
      assert.ok(card1, "child-1 card never dismissed by the ancestor cancel");
      // The background sibling keeps streaming through the whole sequence.
      f.mock.sendChildUpdate("child-2", textChunk("bg streams during root cancel"));
      await waitFor(
        () => f.chat.childNodes().find((c) => c.childSessionId === "child-2")!.snapshot().items.some((i) => i.type === "agent" && i.text === "bg streams during root cancel"),
        "background child streams on",
      );
      // The child reports cancelled idle → its request settles exactly once.
      f.mock.announceSubagent("s1", "child-1", { state: { state: "idle", stopReason: "cancelled" } });
      assert.deepEqual(await permissionP, { outcome: { outcome: "cancelled" } });
      assert.equal(f.chat.pendingInteractions().some((c) => c.child?.childSessionId === "child-1"), false, "cancelled child settled");
      assert.equal(f.chat.answeredPermissions().filter((a) => a.child?.childSessionId === "child-1").length, 1, "settled exactly once");
      assert.deepEqual(f.mock.received.cancel, [{ sessionId: "s1" }], "still zero descendant cancels");
      // The still-running background child retains its request and stays answerable.
      const card2 = f.chat.pendingInteractions().find((c) => c.child?.childSessionId === "child-2")!;
      assert.ok(card2, "background child retains its request");
      assert.equal(f.chat.resolveInteraction(card2.interactionId, { outcome: { outcome: "selected", optionId: "allow" } }), true);
      assert.deepEqual(await backgroundP, { outcome: { outcome: "selected", optionId: "allow" } });
      f.mock.sendChildUpdate("child-2", textChunk("bg streams after settle"));
      await waitFor(
        () => f.chat.childNodes().find((c) => c.childSessionId === "child-2")!.snapshot().items.some((i) => i.type === "agent" && i.text === "bg streams after settle"),
        "background child keeps streaming",
      );
    } finally {
      await f.dispose();
    }
  });
});

// --- tree teardown e2e (20-06, AC-12) -----------------------------------------

describe("tree teardown e2e (20-06, AC-12)", () => {
  const permission = permissionRequest("child-1", "t1");

  it("closing root A retires its whole tree through the existing path; B and its child stay untouched and live; zero child session/close; nothing promoted", async () => {
    // A advertises session/close so the wire tap can prove the ONLY close
    // frame is the root's — never a child's.
    const mockA = createMockAgent({
      initialize: {
        ...DEFAULT_INITIALIZE_RESPONSE,
        agentCapabilities: { sessionCapabilities: { close: {} } },
      },
    });
    const a = makeTreeFixture(mockA, "teardown-a");
    const b = makeTreeFixture(undefined, "teardown-b");
    try {
      await Promise.all([a.chat.start(), b.chat.start()]);
      await Promise.all([a.chat.prompt("turn a"), b.chat.prompt("turn b")]);
      // A: two children — one holding a pending request, one streaming.
      a.mock.announceSubagent("s1", "child-1", { state: { state: "running" }, capabilities: { cancel: {} } });
      a.mock.announceSubagent("s1", "child-2", { state: { state: "running" } });
      b.mock.announceSubagent("s1", "child-1", { state: { state: "running" } });
      await Promise.all([
        waitFor(() => a.chat.childNodes().length === 2, "A's two children"),
        waitFor(() => b.chat.childNodes().length === 1, "B's child"),
      ]);
      const aPermissionP = a.mock.requestPermission(permission);
      await waitFor(() => a.chat.pendingInteractions().length === 1, "A child pending card");
      const aCard = a.chat.pendingInteractions()[0]!;
      a.mock.sendChildUpdate("child-2", textChunk("a child-2 streams"));
      await waitFor(
        () => a.chat.childNodes().find((c) => c.childSessionId === "child-2")!.snapshot().items.length > 0,
        "A child-2 streamed item",
      );
      // Presentation state exists on A's child — teardown must dispose it.
      a.chat.childNodes().find((c) => c.childSessionId === "child-1")!.setViewState({ pinnedScroll: true });
      // B: its own child with its own pending request, still answerable after A closes.
      const bPermissionP = b.mock.requestPermission(permission);
      await waitFor(() => b.chat.pendingInteractions().length === 1, "B child pending card");
      const bCard = b.chat.pendingInteractions()[0]!;
      const bChildBefore = b.chat.childNodes()[0]!.snapshot();
      // CLOSE A — the one teardown path.
      await a.chat.close();
      // A's child request settled cancelled exactly once through retirement.
      assert.deepEqual(await aPermissionP, { outcome: { outcome: "cancelled" } });
      assert.equal(a.chat.pendingInteractions().length, 0, "no A card stays pending");
      // A's child presentation/request state disposed; outcomes retained, historical.
      const aNodes = a.chat.childNodes();
      assert.equal(aNodes.length, 2, "children stay child nodes — none promoted to a standalone chat");
      for (const node of aNodes) {
        assert.equal(node.snapshot().historical, true, "retired node is historical");
        assert.deepEqual(node.viewState(), {}, "presentation state disposed");
        assert.equal(node.cancelPending(), false, "request state disposed");
      }
      assert.ok(
        aNodes.find((c) => c.childSessionId === "child-2")!.snapshot().items.length > 0,
        "recorded child outcomes survive teardown (CR-01)",
      );
      // Wire: exactly the ROOT session/close, never a child's; no child cancel frames.
      assert.deepEqual(a.mock.received.close, [{ sessionId: "s1" }], "root close only — zero child session/close");
      assert.equal(a.mock.received.cancel.length, 0, "no descendant cancel frames on teardown");
      assert.equal(a.spawnCount(), 1, "no per-child process — the root process tree cleanup is untouched");
      // A late answer/callback for A's retired generation is inert.
      assert.equal(a.chat.resolveInteraction(aCard.interactionId, { outcome: { outcome: "selected", optionId: "allow" } }), false);
      assert.equal(a.chat.cancelChildWork("c1").kind, "refused");
      // B and its child: byte-untouched, still live, still answerable.
      assert.deepEqual(b.mock.received.close, [], "B never closed");
      assert.equal(b.chat.childNodes()[0]!.snapshot().historical, false, "B's child never retired");
      assert.deepEqual(b.chat.childNodes()[0]!.snapshot(), bChildBefore, "B's child byte-untouched by A's close");
      assert.equal(b.chat.resolveInteraction(bCard.interactionId, { outcome: { outcome: "selected", optionId: "allow" } }), true);
      assert.deepEqual(await bPermissionP, { outcome: { outcome: "selected", optionId: "allow" } });
      b.mock.sendChildUpdate("child-1", textChunk("b child streams on"));
      await waitFor(
        () => b.chat.childNodes()[0]!.snapshot().items.some((i) => i.type === "agent" && i.text === "b child streams on"),
        "B's child keeps streaming",
      );
      b.mock.emitSessionUpdate("s1", textChunk("b root alive"));
      await waitFor(
        () => b.chat.snapshot().items.some((i) => "text" in i && i.text === "b root alive"),
        "B's root keeps streaming",
      );
      assert.equal(b.spawnCount(), 1);
    } finally {
      await Promise.allSettled([a.dispose(), b.dispose()]);
    }
  });
});

describe("two-root identical-ID interleaved e2e (19-03, AC-03/TREE-02)", () => {
  it("identical session/message ids on two roots interleave with zero shared state and no extra process", async () => {
    const a = makeTreeFixture(undefined, "root-a");
    const b = makeTreeFixture(undefined, "root-b");
    try {
      await Promise.all([a.chat.start(), b.chat.start()]);
      await Promise.all([a.chat.prompt("turn"), b.chat.prompt("turn")]);
      // Identical session ids on both roots ("s1" from both mocks).
      a.mock.announceSubagent("s1", "child-1");
      b.mock.announceSubagent("s1", "child-1");
      a.mock.announceSubagent("child-1", "grand-1");
      b.mock.announceSubagent("child-1", "grand-1");
      await Promise.all([
        waitFor(() => a.chat.childNodes().length === 2, "root A tree"),
        waitFor(() => b.chat.childNodes().length === 2, "root B tree"),
      ]);
      // Identical message ids, DIFFERENT texts per root.
      const chunk = (text: string): SessionUpdate =>
        ({ sessionUpdate: "agent_message_chunk", messageId: "shared-m1", content: { type: "text", text } });
      a.mock.emitSessionUpdate("s1", chunk("root-a only"));
      b.mock.emitSessionUpdate("s1", chunk("root-b only"));
      a.mock.sendChildUpdate("child-1", chunk("child of A"));
      b.mock.sendChildUpdate("child-1", chunk("child of B"));
      a.mock.sendChildUpdate("grand-1", chunk("grand of A"));
      b.mock.sendChildUpdate("grand-1", chunk("grand of B"));
      await Promise.all([
        waitFor(() => a.chat.childNodes().some((c) => c.snapshot().items.length > 0), "A child items"),
        waitFor(() => b.chat.childNodes().some((c) => c.snapshot().items.length > 0), "B child items"),
      ]);
      // Per-owner isolation: every transcript holds only its own texts.
      const texts = (items: readonly TimelineItem[]) => items.map((i) => "text" in i ? i.text ?? "" : "");
      assert.equal(texts(a.chat.snapshot().items).includes("root-b only"), false, "root B content leaked into A");
      assert.equal(texts(b.chat.snapshot().items).includes("root-a only"), false, "root A content leaked into B");
      const childOf = (f: typeof a, sid: string) =>
        texts(f.chat.childNodes().find((c) => c.childSessionId === sid)!.snapshot().items);
      assert.equal(childOf(a, "child-1").includes("child of B"), false);
      assert.equal(childOf(b, "child-1").includes("child of A"), false);
      assert.equal(childOf(a, "grand-1").includes("grand of B"), false);
      assert.equal(childOf(b, "grand-1").includes("grand of A"), false);
      // No extra child process: exactly one spawn per root across the whole tree.
      assert.equal(a.spawnCount(), 1, "children are session nodes, not processes (root A)");
      assert.equal(b.spawnCount(), 1, "children are session nodes, not processes (root B)");
      // Disposing one root leaves the other fully live.
      await a.dispose();
      b.mock.emitSessionUpdate("s1", chunk("still alive"));
      await waitFor(
        () => texts(b.chat.snapshot().items).some((t) => t.includes("still alive")),
        "root B keeps streaming after root A closed",
      );
    } finally {
      await Promise.allSettled([a.dispose(), b.dispose()]);
    }
  });
});

describe("child context e2e (19-04)", () => {
  it("a grandchild inherits directories through its intermediate parent; invalid-directory announcements are rejected at the wire", async () => {
    const f = makeTreeFixture(undefined, "ctx-root");
    try {
      await f.chat.start();
      await f.chat.prompt("root turn"); // cwd "/ws"
      f.mock.announceSubagent("s1", "child-1", { cwd: "/child/work" });
      await waitFor(() => f.chat.childNodes().length === 1, "child");
      const child = f.chat.childNodes()[0]!;
      assert.deepEqual(child.effectiveDirs(), { cwd: "/child/work", additionalDirectories: [] });
      f.mock.announceSubagent("child-1", "grand-1"); // unreported → inherits through the intermediate child
      await waitFor(() => f.chat.childNodes().length === 2, "grandchild");
      const grand = f.chat.childNodes().find((c) => c.childSessionId === "grand-1")!;
      assert.equal(grand.effectiveDirs().cwd, "/child/work", "grandchild inherits from its intermediate parent, not the root");
      // Invalid directory data is rejected by the wire schema itself (-32602
      // at the parser): the frame never reaches host state.
      f.mock.announceSubagent("s1", "child-1", { cwd: "relative/nope" });
      await flushTwice();
      assert.equal(child.effectiveDirs().cwd, "/child/work", "invalid announcement never becomes confirmed context");
      assert.equal(f.chat.childNodes().length, 2, "no phantom node from the invalid frame");
      // Title precedence through the production path.
      f.mock.announceSubagent("s1", "child-1", { title: "Association Label" });
      await waitFor(() => f.chat.childNodes()[0]!.displayTitle() === "Association Label", "association title wins");
      f.mock.sendChildUpdate("child-1", { sessionUpdate: "session_info_update", title: "own title" });
      await waitFor(() => f.chat.childNodes()[0]!.ownTitle() === "own title", "child own title recorded");
      assert.equal(child.displayTitle(), "Association Label", "child title never overwrites the association label");
    } finally {
      await f.dispose();
    }
  });
});

describe("background child work state e2e (19-05)", () => {
  it("a background child keeps updating after the root settles; nothing transitions the root (WORK-02/03)", async () => {
    const f = makeTreeFixture(undefined, "bg-root");
    try {
      await f.chat.start();
      await f.chat.prompt("root turn"); // settles idle (end_turn)
      f.mock.announceSubagent("s1", "child-1", { state: { state: "running" } });
      await waitFor(() => f.chat.childNodes().length === 1, "child announced");
      f.mock.sendChildUpdate("child-1", textChunk("background 1"));
      await waitFor(
        () => f.chat.childNodes()[0]!.snapshot().items.some((i) => i.type === "agent" && i.text === "background 1"),
        "child streaming while root idle",
      );
      assert.equal(f.chat.state().turn.phase, "idle", "child traffic never transitions the root");
      // Root stays settled; the child keeps streaming afterwards.
      f.mock.sendChildUpdate("child-1", { sessionUpdate: "agent_message_chunk", messageId: "bg-m2", content: { type: "text", text: "background 2" } });
      await waitFor(
        () => f.chat.childNodes()[0]!.snapshot().items.some((i) => i.type === "agent" && i.text === "background 2"),
        "child continues after root idle",
      );
      assert.equal(f.chat.state().turn.phase, "idle");
      // The child's reported state keeps updating through associations.
      f.mock.announceSubagent("s1", "child-1", { state: { state: "idle", stopReason: "end_turn" } });
      await waitFor(() => f.chat.childNodes()[0]!.lastWorkState()?.kind === "idle", "the child idle state");
      assert.equal(f.chat.state().turn.phase, "idle", "child idle never claims the root turn");
    } finally {
      await f.dispose();
    }
  });
});

describe("directed messages e2e (19-06)", () => {
  it("a root↔child exchange lands in BOTH transcripts through the production parser (chunk-first, metadata-late)", async () => {
    const f = makeTreeFixture(undefined, "dm-root");
    try {
      await f.chat.start();
      await f.chat.prompt("root turn");
      f.mock.announceSubagent("s1", "child-1", { title: "peer" });
      await waitFor(() => f.chat.childNodes().length === 1, "child");
      // Chunk-first on the child transcript, metadata arrives late.
      f.mock.emitSessionMessageChunk("child-1", "dm-1", { type: "text", text: "are you done?" });
      f.mock.emitSessionMessage("child-1", { messageId: "dm-1", senderSessionId: "child-1", recipientSessionId: "s1" });
      // 35-02: the counterpart participant resolves through the roster chain —
      // the root session renders as the shared host constant, not the raw id.
      await waitFor(
        () => {
          const item = f.chat.childNodes()[0]!.snapshot().items.find((i) => i.type === "sessionMessage");
          return item !== undefined && item.label === "To Root conversation" && item.content === "are you done?";
        },
        "child-side directed entry (To, chunk content retained)",
      );
      // Sibling exchange on the root transcript: From label.
      f.mock.emitSessionMessage("s1", { messageId: "dm-2", senderSessionId: "child-1", recipientSessionId: "s1", content: [{ type: "text", text: "almost" }] });
      await waitFor(
        () => {
          const item = f.chat.snapshot().items.find((i) => i.type === "sessionMessage");
          return item !== undefined && item.label === "From peer" && item.content === "almost";
        },
        "root-side directed entry (From)",
      );
      // Unknown participant: content retained under the known enclosing transcript, link disabled.
      f.mock.emitSessionMessage("s1", { messageId: "dm-3", senderSessionId: "s1", recipientSessionId: "ghost", senderMessageId: "a", recipientMessageId: "b", content: [{ type: "text", text: "kept anyway" }] });
      await waitFor(
        () => f.chat.snapshot().items.some((i) => i.type === "sessionMessage" && (i as { messageId?: string }).messageId === "dm-3"),
        "unknown-participant message retained",
      );
      const ghostItem = f.chat.snapshot().items.find((i) => i.type === "sessionMessage" && (i as { messageId?: string }).messageId === "dm-3") as { references?: { state?: string } };
      assert.equal(ghostItem.references?.state, "disabled");
      // Directed traffic never prompts, forwards or queues: root stays idle.
      assert.equal(f.chat.state().turn.phase, "idle");
      assert.equal(f.chat.queuedProjection().items.length, 0);
    } finally {
      await f.dispose();
    }
  });
});

// --- child interactions e2e (20-01, AC-08) -------------------------------------

describe("child interactions e2e (20-01)", () => {
  const permission = permissionRequest("child-1", "t1");

  it("identical raw request ids interleaved across two roots' children resolve to their own owners only (ATTN-03)", async () => {
    const a = makeTreeFixture(undefined, "id-root-a");
    const b = makeTreeFixture(undefined, "id-root-b");
    try {
      await Promise.all([a.chat.start(), b.chat.start()]);
      await Promise.all([a.chat.prompt("turn"), b.chat.prompt("turn")]);
      a.mock.announceSubagent("s1", "child-1", { title: "A" });
      b.mock.announceSubagent("s1", "child-1", { title: "B" });
      await Promise.all([
        waitFor(() => a.chat.childNodes().length === 1, "A child"),
        waitFor(() => b.chat.childNodes().length === 1, "B child"),
      ]);
      // Both SDK connections mint overlapping raw ids — assert by accepting
      // whatever ids arrive and proving owner-scoped resolution instead.
      const pa = a.mock.requestPermission(permission);
      const pb = b.mock.requestPermission(permission);
      await Promise.all([
        waitFor(() => a.chat.pendingInteractions().some((c) => c.child?.childSessionId === "child-1"), "A card"),
        waitFor(() => b.chat.pendingInteractions().some((c) => c.child?.childSessionId === "child-1"), "B card"),
      ]);
      const cardA = a.chat.pendingInteractions().find((c) => c.child !== undefined)!;
      const cardB = b.chat.pendingInteractions().find((c) => c.child !== undefined)!;
      assert.equal(a.chat.resolveInteraction(cardA.interactionId, { outcome: { outcome: "selected", optionId: "allow" } }), true);
      assert.equal(b.chat.resolveInteraction(cardB.interactionId, { outcome: { outcome: "selected", optionId: "deny" } }), true);
      // Each agent received its OWN answer — never the other root's.
      assert.deepEqual(await pa, { outcome: { outcome: "selected", optionId: "allow" } });
      assert.deepEqual(await pb, { outcome: { outcome: "selected", optionId: "deny" } });
      assert.equal(b.chat.pendingInteractions().length, 0);
      assert.equal(a.chat.pendingInteractions().length, 0);
    } finally {
      await Promise.allSettled([a.dispose(), b.dispose()]);
    }
  });
});
