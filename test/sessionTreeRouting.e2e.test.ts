import { cancelCapturedTurn } from "./support/capturedCancel.js";
import assert from "node:assert/strict";
import type { SessionUpdate } from "@agentclientprotocol/sdk/unstable";
import { makeTreeFixture, waitFor } from "./support/sessionTreeHarness.js";
import { policyApplicationProbe } from "../src/subagents/interactions.js";
import type { RequestPermissionRequest } from "@agentclientprotocol/sdk/unstable";
import { createMockAgent, DEFAULT_INITIALIZE_RESPONSE } from "./mocks/agent.js";
import { loadHostPanel, startChat, waitFor as waitForHost, flushTwice } from "./support/panelHostHarness.js";
import { renderer } from "./support/fakeDom.js";
import type { Element as FakeElement } from "./support/fakeDom.js";

const text = (t: string): SessionUpdate =>
  ({ sessionUpdate: "agent_message_chunk", messageId: `m-${t}`, content: { type: "text", text: t } });

describe("session tree routing e2e (19-01)", () => {
  it("announced child content reduces into the child timeline through the real transport, not the root (TREE-01, CHILD-01)", async () => {
    const f = makeTreeFixture();
    try {
      await f.chat.start();
      await f.chat.prompt("root turn"); // session s1
      f.mock.announceSubagent("s1", "child-1");
      await waitFor(() => f.chat.childNodes().length === 1, "child node creation");
      f.mock.sendChildUpdate("child-1", text("child says hi"));
      await waitFor(
        () => f.chat.childNodes()[0]!.snapshot().items.some((i) => i.type === "agent" && i.text === "child says hi"),
        "child item to land in the child timeline",
      );
      // Root transcript contains ZERO child items.
      assert.equal(
        f.chat.snapshot().items.some((i) => "text" in i && i.text === "child says hi"),
        false,
      );
    } finally {
      await f.dispose();
    }
  });

  it("a repeated subagent_update patches the same node — child count stays 1 (ASSOC-01)", async () => {
    const f = makeTreeFixture();
    try {
      await f.chat.start();
      await f.chat.prompt("root turn");
      f.mock.announceSubagent("s1", "child-1", { title: "first" });
      await waitFor(() => f.chat.childNodes().length === 1, "first announcement");
      f.mock.announceSubagent("s1", "child-1", { title: "second" });
      await new Promise((r) => setTimeout(r, 50));
      assert.equal(f.chat.childNodes().length, 1);
    } finally {
      await f.dispose();
    }
  });

  it("root updates before/between/after child frames keep reducing into the root timeline (no misrouting)", async () => {
    const f = makeTreeFixture();
    try {
      await f.chat.start();
      await f.chat.prompt("root turn");
      f.mock.emitSessionUpdate("s1", text("root-a"));
      await waitFor(() => f.chat.snapshot().items.some((i) => i.type === "agent" && i.text === "root-a"), "root-a");
      f.mock.announceSubagent("s1", "child-1");
      await waitFor(() => f.chat.childNodes().length === 1, "child node");
      f.mock.sendChildUpdate("child-1", text("child-1"));
      await waitFor(
        () => f.chat.childNodes()[0]!.snapshot().items.some((i) => i.type === "agent" && i.text === "child-1"),
        "child item",
      );
      f.mock.emitSessionUpdate("s1", text("root-b"));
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
      f.mock.sendChildUpdate("grandchild-1", text("deep work"));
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
      f.mock.emitSessionUpdate("ghost-session", text("phantom"));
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
  const permission: RequestPermissionRequest = {
    sessionId: "child-1",
    toolCall: { toolCallId: "t1", title: "Sandbox" },
    options: [
      { optionId: "allow", name: "Allow", kind: "allow_once" },
      { optionId: "deny", name: "Deny", kind: "reject_once" },
    ],
  };

  it("authorize+cancel a running child sends exactly one session/cancel (child sessionId, root connection); duplicate is inert; cancelled idle settles pending requests once", async () => {
    const f = makeTreeFixture(undefined, "cancel-e2e-1");
    try {
      await f.chat.start();
      await f.chat.prompt("root turn");
      f.mock.announceSubagent("s1", "child-1", { state: { state: "running" }, capabilities: { cancel: {} } });
      await waitFor(() => f.chat.childNodes().length === 1, "child announced");
      // A pending permission and elicitation belong to the cancelled child.
      const permissionP = f.mock.requestPermission(permission);
      const elicitationP = f.mock.elicitationCreate({ sessionId: "child-1", mode: "form", message: "Pick", requestedSchema: { type: "object", properties: {} } } as never);
      await waitFor(() => f.chat.pendingInteractions().length === 2, "two child cards");
      assert.equal(f.chat.cancelChildWork("c1").kind, "sent");
      await waitFor(() => f.mock.received.cancel.length === 1, "wire cancel observed");
      assert.deepEqual(f.mock.received.cancel, [{ sessionId: "child-1" }], "child sessionId on the root connection");
      assert.equal(f.chat.cancelChildWork("c1").kind, "already-pending", "duplicate activation resends nothing");
      // Direct cancellation settles the child's requests exactly once.
      await waitFor(() => f.chat.pendingInteractions().length === 0, "cards settled");
      assert.deepEqual(await permissionP, { outcome: { outcome: "cancelled" } });
      assert.deepEqual(await elicitationP, { action: "cancel" });
      // The child confirms: reported idle with stopReason cancelled.
      f.mock.announceSubagent("s1", "child-1", { state: { state: "idle", stopReason: "cancelled" } });
      await waitFor(() => f.chat.childNodes()[0]!.cancelPending() === false, "flag cleared by cancelled idle");
      assert.deepEqual(f.mock.received.cancel, [{ sessionId: "child-1" }], "still exactly one wire cancel");
    } finally {
      await f.dispose();
    }
  });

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
  const permission: RequestPermissionRequest = {
    sessionId: "child-1",
    toolCall: { toolCallId: "t1", title: "Sandbox" },
    options: [
      { optionId: "allow", name: "Allow", kind: "allow_once" },
      { optionId: "deny", name: "Deny", kind: "reject_once" },
    ],
  };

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
      f.mock.sendChildUpdate("child-2", text("bg streams during root cancel"));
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
      f.mock.sendChildUpdate("child-2", text("bg streams after settle"));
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
  const permission: RequestPermissionRequest = {
    sessionId: "child-1",
    toolCall: { toolCallId: "t1", title: "Sandbox" },
    options: [
      { optionId: "allow", name: "Allow", kind: "allow_once" },
      { optionId: "deny", name: "Deny", kind: "reject_once" },
    ],
  };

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
      a.mock.sendChildUpdate("child-2", text("a child-2 streams"));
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
      b.mock.sendChildUpdate("child-1", text("b child streams on"));
      await waitFor(
        () => b.chat.childNodes()[0]!.snapshot().items.some((i) => i.type === "agent" && i.text === "b child streams on"),
        "B's child keeps streaming",
      );
      b.mock.emitSessionUpdate("s1", text("b root alive"));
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
      const texts = (items: { type: string; text?: string }[]) => items.map((i) => i.text ?? "");
      assert.equal(texts(a.chat.snapshot().items as never).includes("root-b only"), false, "root B content leaked into A");
      assert.equal(texts(b.chat.snapshot().items as never).includes("root-a only"), false, "root A content leaked into B");
      const childOf = (f: typeof a, sid: string) =>
        texts(f.chat.childNodes().find((c) => c.childSessionId === sid)!.snapshot().items as never);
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
        () => texts(b.chat.snapshot().items as never).some((t) => t.includes("still alive")),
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
      await new Promise((r) => setTimeout(r, 100));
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
      f.mock.sendChildUpdate("child-1", text("background 1"));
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
      await new Promise((r) => setTimeout(r, 100));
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

// --- review-fix regression (19-REVIEW CR-01) -----------------------------------

describe("session tree generation retire e2e (19-REVIEW CR-01)", () => {
  it("retiring the generation marks the child node historical — outcomes retained, never presented as current (spec §6, CHILD-06)", async () => {
    const f = makeTreeFixture();
    try {
      await f.chat.start();
      await f.chat.prompt("root turn");
      f.mock.announceSubagent("s1", "child-1");
      await waitFor(() => f.chat.childNodes().length === 1, "child node creation");
      const childUsage: SessionUpdate = { sessionUpdate: "usage_update", used: 42, size: 200, cost: { amount: 0.3, currency: "USD" } };
      f.mock.sendChildUpdate("child-1", childUsage);
      await waitFor(() => {
        const r = f.chat.childNodes()[0]!.usageRecord();
        return r.reported === true;
      }, "child usage record reported");
      assert.equal(f.chat.childNodes()[0]!.snapshot().historical, false);
      await f.chat.close();
      const node = f.chat.childNodes()[0]!;
      const record = node.usageRecord();
      assert.ok(record.reported === true && record.historical === true, "retired usage stays recorded but is labeled historical");
      assert.equal(node.snapshot().historical, true);
    } finally {
      await f.dispose();
    }
  });
});

// --- child interactions e2e (20-01, AC-08) -------------------------------------

describe("child interactions e2e (20-01)", () => {
  const permission: RequestPermissionRequest = {
    sessionId: "child-1",
    toolCall: { toolCallId: "t1", title: "Sandbox" },
    options: [
      { optionId: "allow", name: "Allow", kind: "allow_once" },
      { optionId: "deny", name: "Deny", kind: "reject_once" },
    ],
  };

  it("a child permission request while the root is idle and another root streams stays child-owned and answerable (ATTN-01/03, AC-08)", async () => {
    const a = makeTreeFixture(undefined, "e2e-root-a");
    const b = makeTreeFixture(undefined, "e2e-root-b");
    try {
      await Promise.all([a.chat.start(), b.chat.start()]);
      await Promise.all([a.chat.prompt("turn a"), b.chat.prompt("turn b")]);
      a.mock.announceSubagent("s1", "child-1", { title: "A1" });
      b.mock.announceSubagent("s1", "child-1", { title: "B1" });
      await Promise.all([
        waitFor(() => a.chat.childNodes().length === 1, "A child"),
        waitFor(() => b.chat.childNodes().length === 1, "B child"),
      ]);
      // Root B keeps streaming while root A is idle with a pending CHILD request.
      b.mock.emitSessionUpdate("s1", text("b streams"));
      const pending = a.mock.requestPermission(permission);
      await waitFor(() => a.chat.pendingInteractions().some((c) => c.child?.childSessionId === "child-1"), "child-owned card");
      assert.equal(a.chat.state().turn.phase, "idle", "child request leaves the root turn idle");
      await waitFor(() => b.chat.snapshot().items.some((i) => "text" in i && i.text === "b streams"), "B streaming");
      const card = a.chat.pendingInteractions().find((c) => c.child?.childSessionId === "child-1")!;
      assert.equal(card.child!.rootChatId, "e2e-root-a");
      assert.equal(a.chat.resolveInteraction(card.interactionId, { outcome: { outcome: "selected", optionId: "deny" } }), true);
      assert.deepEqual(await pending, { outcome: { outcome: "selected", optionId: "deny" } });
    } finally {
      await Promise.allSettled([a.dispose(), b.dispose()]);
    }
  });

  it("an elicitation under effective allow-all stays explicit; the policy function is reached only by the permission path (ATTN-02)", async () => {
 const f = makeTreeFixture(undefined, "e2e-eli", { autoApproveSetting: () => ({ mode: "allowAll", layer: "global" }) });
    try {
      await f.chat.start();
      await f.chat.prompt("root turn");
      f.mock.announceSubagent("s1", "child-1", { title: "Ask" });
      await waitFor(() => f.chat.childNodes().length === 1, "child");
      policyApplicationProbe.count = 0;
      const elicitation = f.mock.elicitationCreate({ sessionId: "child-1", mode: "form", message: "Pick one", requestedSchema: { type: "object", properties: {} } } as never);
      await waitFor(() => f.chat.pendingInteractions().some((c) => c.kind === "elicitation"), "explicit elicitation card");
      assert.equal(policyApplicationProbe.count, 0, "elicitation registration never consults the policy function");
      const card = f.chat.pendingInteractions().find((c) => c.kind === "elicitation")!;
      assert.equal(f.chat.resolveInteraction(card.interactionId, { action: "cancel" }), true);
      assert.deepEqual(await elicitation, { action: "cancel" });
      // The permission path under allow-all consults the policy exactly once.
      const permissionReq = f.mock.requestPermission(permission);
      await Promise.allSettled([permissionReq]);
      assert.equal(policyApplicationProbe.count, 1);
    } finally {
      await f.dispose();
    }
  });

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

// --- child navigation e2e (21-03, INSP-01/02, AC-05/07) ------------------------

describe("child navigation e2e (21-03, INSP-01/02, AC-05/07)", () => {
  const postsLast = (posts: Record<string, unknown>[], pred: (p: Record<string, unknown>) => boolean) =>
    [...posts].reverse().find(pred);
  const childText = (t: string): SessionUpdate =>
    ({ sessionUpdate: "agent_message_chunk", messageId: `cm-${t}`, content: { type: "text", text: t } });

  it("selecting an announced child opens its transcript at ZERO new protocol frames; root draft/anchor/attachments survive the round trip", async () => {
    const h = loadHostPanel(undefined, undefined, {
      pickAttachments: () => Promise.resolve([{ fsPath: "/w/notes.txt", size: 12 }]),
    });
    const chatId = await startChat(h);
    const tools = h.toolsFor(chatId);
    await h.receive({ command: "chat/send", chatId, text: "root turn" }); // settles idle
    await waitForHost(() => tools.mock.received.prompt.length === 1);
    tools.mock.announceSubagent("s1", "child-1", { title: "Researcher", state: { state: "running" }, capabilities: { cancel: {} } });
    const childId = await waitForHost(() => h.panel.overview.childIdsByChat()[chatId]?.[0]);
    tools.mock.sendChildUpdate("child-1", childText("child work"));
    // Root UI state to survive: draft, pinned anchor, one attachment chip.
    await h.receive({ command: "chat/draft", chatId, text: "unsent root draft" });
    await h.receive({ command: "chat/anchor", chatId, pinned: true });
    await h.receive({ command: "chat/attach", chatId });
    await waitForHost(() => (postsLast(h.posts,(p) => p.t === "chat-attachments") as { attachments?: unknown[] })?.attachments?.length === 1);
    const rootSnapshot = (h.registry.get(chatId)!.chat as never as { snapshot(): { rev: number } }).snapshot();
    const framesBefore = h.rpcCount();
    // Select the child through the production overview surface.
    h.panel.overview.activateChild(chatId, childId);
    await flushTwice();
    const view = postsLast(h.posts,(p) => p.t === "view" && p.view === "show-child") as Record<string, unknown>;
    assert.ok(view, "the show-child view message was posted");
    assert.equal(view.chatId, chatId);
    assert.equal(view.childId, childId);
    assert.equal(view.designation, "Subagent · Researcher");
    const crumb = (view.breadcrumb as { label: string; chatId: string }[])[0]!;
    assert.equal(crumb.chatId, chatId, "breadcrumb root link targets the owning root");
    assert.ok(typeof crumb.label === "string" && crumb.label.length > 0, "breadcrumb label is host-computed");
    assert.equal(typeof view.pinnedNotice, "string");
    assert.match(String(view.pinnedNotice), /^This subagent's work is assigned by /);
    assert.equal(view.draft, null);
    assert.equal("availableCommands" in view, false);
    assert.equal("sessionOptions" in view, false);
    assert.equal("autoApprove" in view, false);
    assert.equal("composerHeight" in view, false);
    assert.equal(view.cancelPermitted, true);
    // The child snapshot rides the child node's own rev/items — never the root's.
    const childNodeSnapshot = (
      h.registry.get(chatId)!.chat as never as {
 childNodes(): { childId: string; snapshot(): { rev: number; items: { text?: string }[] } }[];
      }
    ).childNodes().find((n) => n.childId === childId)!.snapshot();
    const snap = postsLast(h.posts,(p) => p.t === "snapshot") as { chatId: string; rev: number; items: { text?: string }[] };
    assert.equal(snap.rev, childNodeSnapshot.rev);
    assert.ok(snap.items.some((i) => i.text === "child work"), "child transcript displayed");
    // ZERO protocol frames across select → inspect → return (AC-05).
    h.panel.activateChat(chatId, "overview");
    await flushTwice();
    assert.equal(h.rpcCount(), framesBefore, "select/inspect/return sent zero ACP RPCs");
    assert.equal(tools.mock.received.cancel.length, 0);
    const back = postsLast(h.posts,(p) => p.t === "view" && p.view === "show-chat") as Record<string, unknown>;
    assert.equal(back.chatId, chatId);
    assert.equal(back.draft, "unsent root draft", "root draft survived the child round trip");
    assert.equal(back.pinned, true, "root scroll pin survived");
    const attachments = postsLast(h.posts,(p) => p.t === "chat-attachments") as { attachments: unknown[] };
    assert.equal(attachments.attachments.length, 1, "attachment chips restored");
    const rootAfter = (h.registry.get(chatId)!.chat as never as { snapshot(): { rev: number } }).snapshot();
    assert.equal(rootAfter.rev, rootSnapshot.rev, "root timeline untouched by child display");
  });

  it("a forged root-shaped send/queue/draft while the child is displayed is inert — no frame, no root state change; the queued prompt survives", async () => {
    const h = loadHostPanel(() => ({ prompt: () => new Promise(() => {}) })); // turn never settles
    const chatId = await startChat(h);
    const tools = h.toolsFor(chatId);
    await h.receive({ command: "chat/send", chatId, text: "first" }); // running turn
    await waitForHost(() => tools.mock.received.prompt.length === 1);
    await h.receive({ command: "chat/send", chatId, text: "queued while busy" }); // enqueues
    await waitForHost(() => (postsLast(h.posts,(p) => p.t === "queued-prompts") as { count: number }).count === 1);
    tools.mock.announceSubagent("s1", "child-1");
    const childId = await waitForHost(() => h.panel.overview.childIdsByChat()[chatId]?.[0]);
    const framesBefore = h.rpcCount();
    h.panel.overview.activateChild(chatId, childId);
    await flushTwice();
    assert.ok(postsLast(h.posts,(p) => p.t === "view")?.view === "show-child");
    // Forged root-shaped intents during child display — all die at the validator.
    await h.receive({ command: "chat/send", chatId, text: "forged during child display" });
    await h.receive({ command: "chat/draft", chatId, text: "forged draft" });
    await h.receive({ command: "chat/queue-clear", chatId });
    assert.ok(h.log.some((l) => l.includes("outside the chat view")), "the forged intents were rejected by the view gate");
    assert.equal(h.rpcCount(), framesBefore, "zero protocol frames for the forged batch");
    assert.equal(tools.mock.received.prompt.length, 1, "no second prompt frame");
    // Return to the root: the queued prompt survived the child navigation.
    h.panel.activateChat(chatId, "overview");
    await flushTwice();
    const queued = postsLast(h.posts,(p) => p.t === "queued-prompts") as { count: number; items: { preview: string }[] };
    assert.equal(queued.count, 1);
    assert.equal(queued.items[0]!.preview.includes("queued while busy"), true);
  });

  it("webview reload during child display replays the child view at zero RPCs", async () => {
    const h = loadHostPanel();
    const chatId = await startChat(h);
    const tools = h.toolsFor(chatId);
    await h.receive({ command: "chat/send", chatId, text: "hi" });
    await waitForHost(() => tools.mock.received.prompt.length === 1);
    tools.mock.announceSubagent("s1", "child-1");
    const childId = await waitForHost(() => h.panel.overview.childIdsByChat()[chatId]?.[0]);
    h.panel.overview.activateChild(chatId, childId);
    await flushTwice();
    const framesBefore = h.rpcCount();
    h.reResolve();
    await flushTwice();
    const replayed = postsLast(h.posts,(p) => p.t === "view") as Record<string, unknown>;
    assert.equal(replayed.view, "show-child", "reload replays the child view");
    assert.equal(replayed.childId, childId);
    // The replayed snapshot rides the CHILD node's own rev — the reload
    // replays the displayed child's transcript, never the root's.
    const childNodeSnapshot = (
      h.registry.get(chatId)!.chat as never as {
        childNodes(): { childId: string; snapshot(): { rev: number } }[];
      }
    ).childNodes().find((n) => n.childId === childId)!.snapshot();
    const replayedSnap = postsLast(h.posts, (p) => p.t === "snapshot") as { chatId: string; rev: number };
    assert.equal(replayedSnap.chatId, chatId);
    assert.equal(replayedSnap.rev, childNodeSnapshot.rev, "the replayed snapshot is the child's own");
    assert.equal(h.rpcCount(), framesBefore, "reload replay sends zero RPCs");
  });

  it("an armed restart confirmation is NOT confirmable from the child view — §11 restricted set (21-CR-01)", async () => {
    // A turn that never settles keeps the chat restart-eligible.
    const h = loadHostPanel(() => ({ prompt: () => new Promise(() => {}) }));
    const chatId = await startChat(h);
    const tools = h.toolsFor(chatId);
    await h.receive({ command: "chat/send", chatId, text: "never settles" });
    await waitForHost(() => tools.mock.received.prompt.length === 1);
    tools.mock.announceSubagent("s1", "child-1", { title: "Researcher", state: { state: "running" } });
    const childId = await waitForHost(() => h.panel.overview.childIdsByChat()[chatId]?.[0]);
    // Arm the host-owned confirmation lease from the overview, then open the child.
    h.panel.overviewActions.restartRequest(chatId);
    await flushTwice();
    h.panel.overview.activateChild(chatId, childId);
    await flushTwice();
    assert.equal(
      postsLast(h.posts, (p) => p.t === "view")?.view,
      "show-child",
      "the child view is displayed",
    );
    const framesBefore = h.rpcCount();
    const initsBefore = tools.mock.received.initialize.length;
    // The armed lease dies at the validator: a root-level restart must never
    // be confirmable from the restricted child surface.
    await h.receive({ command: "recovery/restart-confirm", chatId });
    assert.ok(
      h.log.some((l) => l.includes("restart-confirm") && l.includes("outside the chat view")),
      "the restart-confirm intent was rejected while the child was displayed",
    );
    assert.equal(h.rpcCount(), framesBefore, "the rejected confirm sent zero frames");
    assert.equal(tools.mock.received.initialize.length, initsBefore, "no restart fired");
    // Returning to the chat view restores the lease's confirmability.
    h.panel.activateChat(chatId, "overview");
    await flushTwice();
    await h.receive({ command: "recovery/restart-confirm", chatId });
    await flushTwice();
    await flushTwice();
    assert.equal(
      tools.mock.received.initialize.length,
      initsBefore + 1,
      "the same lease confirms from the chat view",
    );
  });

  it("renderer: the restricted child shell renders the strip and PHYSICALLY omits every forbidden control (INSP-02)", () => {
    const r = renderer(false);
    r.receive({
      t: "view", view: "show-child", chatId: "root-1", childId: "c1", cwd: "/ws",
      designation: "Subagent · Researcher",
      breadcrumb: [
        { label: "Root talk", chatId: "root-1" },
        { label: "Mid agent", chatId: "root-1", childId: "c0" },
      ],
      pinnedNotice: "This subagent's work is assigned by Root talk.",
      cancelPermitted: true, cancelPending: false, historical: false, draft: null,
    });
    const byId = (id: string) => r.document.getElementById(id);
    assert.equal(byId("child-designation")?.textContent, "Subagent · Researcher");
    assert.equal(byId("child-notice")?.textContent, "This subagent's work is assigned by Root talk.");
    assert.ok(byId("child-cancel"), "capability-gated cancel renders");
    assert.ok(byId("timeline"), "timeline region renders");
    // PHYSICAL omission — no disabled ghost chrome (INSP-02).
    for (const id of ["composer-input", "composer-btn", "composer-attach", "queue-preview", "options-opener", "banner-title", "status-bar"]) {
      assert.equal(byId(id), undefined, `${id} must not exist in the child view`);
    }
    // The timeline renders the child snapshot through the shared machinery.
    r.receive({ t: "snapshot", chatId: "root-1", childId: "c1", rev: 1, items: [{ type: "notice", id: "i1", text: "child says hi" }] });
    assert.ok(r.rows().some((row) => row.textContent?.includes("child says hi")), "child item rendered");
    // Breadcrumb links post LOCAL select intents — root and ancestor legs.
    const crumbs = byId("child-breadcrumb")!.children.filter((c) => c.tag === "button");
    crumbs[0]!.click();
    crumbs[1]!.click();
    // vm-realm objects: compare plain clones, never references.
    const plain = (m: Record<string, unknown>) => JSON.parse(JSON.stringify(m)) as Record<string, unknown>;
    const selects = r.sent.filter((m) => m.command === "child/select").map(plain);
    assert.deepEqual(selects, [
      { command: "child/select", chatId: "root-1" },
      { command: "child/select", chatId: "root-1", childId: "c0" },
    ]);
    byId("child-cancel")!.click();
    assert.deepEqual(r.sent.filter((m) => m.command === "child/cancel-work").map(plain), [
      { command: "child/cancel-work", chatId: "root-1", childId: "c1" },
    ]);
  });

  it("renderer: cancel-gated and Cancelling… facts follow the host message; no cancel button when not permitted", () => {
    const r = renderer(false);
    const base = {
      t: "view" as const, view: "show-child" as const, chatId: "root-1", childId: "c1", cwd: "/ws",
      designation: "Subagent · Worker", breadcrumb: [{ label: "Root", chatId: "root-1" }],
      pinnedNotice: "This subagent's work is assigned by Root.", historical: false, draft: null,
    };
    r.receive({ ...base, cancelPermitted: false, cancelPending: false });
    assert.equal(r.root.querySelector("[data-role=\"child-cancel\"]"), undefined, "no cancel control when not permitted");
    r.receive({ ...base, cancelPermitted: true, cancelPending: true });
    // 56-16 (UI-SPEC §10): while pending only the cancelling word shows.
    assert.equal(r.root.querySelector("[data-role=\"child-cancel\"]"), undefined, "no cancel button while pending");
    assert.equal(r.root.querySelector("[data-role=\"child-cancelling\"]")?.textContent, "Cancelling…");
    r.receive({ ...base, cancelPermitted: true, cancelPending: false });
    assert.equal(r.root.querySelector("[data-role=\"child-cancel\"]")?.textContent, "Cancel current work");
  });

  it("renderer: a foreign-child snapshot never repaints the displayed child", () => {
    const r = renderer(false);
    r.receive({
      t: "view", view: "show-child", chatId: "root-1", childId: "c1", cwd: "/ws",
      designation: "Subagent · Researcher",
      breadcrumb: [{ label: "Root talk", chatId: "root-1" }],
      pinnedNotice: "This subagent's work is assigned by Root talk.",
      cancelPermitted: false, cancelPending: false, historical: false, draft: null,
    });
    r.receive({ t: "snapshot", chatId: "root-1", childId: "c1", rev: 1, items: [{ type: "notice", id: "own-1", text: "own item" }] });
    const timeline = r.root.querySelector("[data-role=\"timeline\"]");
    const rows = [...r.rows()];
    assert.ok(timeline);
    assert.equal(rows.length, 1, "the displayed child rendered its snapshot");

    // A snapshot for a different child (and the root) must leave the displayed
    // timeline and its row nodes untouched (T-31-08 scoping guard).
    r.receive({ t: "snapshot", chatId: "root-1", childId: "c2", rev: 9, items: [{ type: "notice", id: "foreign-1", text: "not mine" }] });
    r.receive({ t: "snapshot", chatId: "root-1", rev: 9, items: [{ type: "notice", id: "root-1", text: "root item" }] });

    assert.equal(r.root.querySelector("[data-role=\"timeline\"]"), timeline, "[data-role='timeline'] keeps identity");
    assert.deepEqual(r.rows(), rows, "the displayed rows keep identity");
    assert.equal(r.document.getElementById("foreign-1"), undefined, "the foreign child's row never renders");
    assert.equal(r.document.getElementById("root-1"), undefined, "a root snapshot never re-shells the child");
  });

  it("renderer: root-owned recovery/restart/stalled cards never render in the child view — snapshot replay and live pushes are inert there (21-CR-01)", () => {
    const r = renderer(false);
    r.receive({
      t: "view", view: "show-child", chatId: "root-1", childId: "c1", cwd: "/ws",
      designation: "Subagent · Researcher",
      breadcrumb: [{ label: "Root talk", chatId: "root-1" }],
      pinnedNotice: "This subagent's work is assigned by Root talk.",
      cancelPermitted: false, cancelPending: false, historical: false, draft: null,
    });
    // A snapshot replay into the child timeline must not re-render the
    // root-owned cards (the §11 restricted-set breach surface).
    r.receive({ t: "snapshot", chatId: "root-1", childId: "c1", rev: 2, items: [] });
    assert.equal(r.root.querySelector("[data-role=recovery-card]"), undefined, "no recovery card in the child timeline");
    assert.equal(r.root.querySelector("[data-role=restart-card]"), undefined, "no restart confirmation in the child timeline");
    assert.equal(r.root.querySelector("[data-role=stalled-card]"), undefined, "no stalled warning in the child timeline");
    // Live host pushes of the same card states are inert in the child view.
    r.receive({ t: "turn", chatId: "root-1", phase: "running", ready: true, stateWord: null });
    r.receive({ t: "recovery", chatId: "root-1", kind: "restore-failed", agentName: "a", agentDisplayName: "A", cwd: "/ws" });
    r.receive({ t: "restart", chatId: "root-1", confirmRestart: true, agentName: "a", agentDisplayName: "A", cwd: "/ws" });
    r.receive({ t: "turn-health", chatId: "root-1", health: { thresholdSeconds: 60, secondsSinceProgress: 90 } });
    assert.equal(r.root.querySelector("[data-role=recovery-card]"), undefined, "live recovery push renders nothing here");
    assert.equal(r.root.querySelector("[data-role=restart-card]"), undefined, "live restart push renders nothing here");
    assert.equal(r.root.querySelector("[data-role=stalled-card]"), undefined, "live health push renders nothing here");
  });

  it("cancel from the child header strip rides the panel dispatch: exactly one session/cancel, then the Cancelling… overlay clears on the authoritative idle", async () => {
    const h = loadHostPanel(() => ({ prompt: () => new Promise(() => {}) })); // turn never settles
    const chatId = await startChat(h);
    const tools = h.toolsFor(chatId);
    await h.receive({ command: "chat/send", chatId, text: "root turn" });
    await waitForHost(() => tools.mock.received.prompt.length === 1);
    tools.mock.announceSubagent("s1", "child-1", {
      title: "Researcher",
      state: { state: "running" },
      capabilities: { cancel: {} },
    });
    const childId = await waitForHost(() => h.panel.overview.childIdsByChat()[chatId]?.[0]);
    h.panel.overview.activateChild(chatId, childId);
    await flushTwice();
    const cancelBaseline = h.posts.length;
    // Cancel from the child strip — through the SAME validated panel intent
    // the renderer's child-cancel button posts (child/cancel-work).
    await h.receive({ command: "child/cancel-work", chatId, childId });
    await waitForHost(() => (tools.mock.received.cancel.length === 1 ? tools.mock.received.cancel[0] : undefined));
    assert.deepEqual(tools.mock.received.cancel, [{ sessionId: "child-1" }], "child sessionId on the root connection");
    // 31-02: the Cancelling… overlay follows as a diffed child-facts patch —
    // the view is never re-presented for a strip change.
    await waitForHost(() => {
      const f = postsLast(h.posts, (p) => p.t === "child-facts") as { childId?: string; cancelPending?: boolean } | undefined;
      return f?.childId === childId && f.cancelPending === true ? f : undefined;
    });
    // Duplicate dispatch while pending is inert — still exactly one cancel.
    await h.receive({ command: "child/cancel-work", chatId, childId });
    // The authoritative cancelled idle clears the pending flag (exactly once).
    tools.mock.announceSubagent("s1", "child-1", { state: { state: "idle", stopReason: "cancelled" } });
    await waitForHost(() => {
      const f = postsLast(h.posts, (p) => p.t === "child-facts") as { childId?: string; cancelPending?: boolean } | undefined;
      return f?.childId === childId && f.cancelPending === false ? f : undefined;
    });
    assert.equal(tools.mock.received.cancel.length, 1, "exactly one session/cancel");
    // 31-04 (POST-01): the blocked/cleared pair is a strip patch, never a re-shell.
    const cancelSlice = h.posts.slice(cancelBaseline);
    assert.equal(cancelSlice.filter((p) => p.t === "view" && p.view === "show-child").length, 0,
      "a cancel intent re-presents no child view");
    assert.equal(cancelSlice.filter((p) => p.t === "snapshot" && p.childId !== undefined).length, 0,
      "a cancel intent re-posts no child snapshot");
  });

  it("a live child update posts exactly one child op with the new item, zero view/snapshot and zero RPCs", async () => {
    const h = loadHostPanel();
    const chatId = await startChat(h);
    const tools = h.toolsFor(chatId);
    await h.receive({ command: "chat/send", chatId, text: "hi" });
    await waitForHost(() => tools.mock.received.prompt.length === 1);
    tools.mock.announceSubagent("s1", "child-1", { title: "Researcher", state: { state: "running" } });
    const childId = await waitForHost(() => h.panel.overview.childIdsByChat()[chatId]?.[0]);
    tools.mock.sendChildUpdate("child-1", childText("first child item"));
    h.panel.overview.activateChild(chatId, childId);
    await flushTwice();
    const framesBefore = h.rpcCount();
    const postsBefore = h.posts.length;
    // A live update on the displayed child — one incremental child op, no
    // re-shell and no RPC.
    tools.mock.sendChildUpdate("child-1", childText("second child item"));
    const op = await waitForHost(() =>
      h.posts.slice(postsBefore).find((p) => p.t === "op" && p.childId === childId) as Record<string, unknown> | undefined,
    );
    await new Promise((r) => setTimeout(r, 40));
    await flushTwice();
    const slice = h.posts.slice(postsBefore);
    assert.equal(slice.filter((p) => p.t === "op" && p.childId === childId).length, 1, "exactly one child op");
    assert.ok(JSON.stringify(op).includes("second child item"), "the op carries the new child item");
    assert.equal(slice.filter((p) => p.t === "view").length, 0, "a live update re-presents no view");
    assert.equal(slice.filter((p) => p.t === "snapshot").length, 0, "a live update re-posts no snapshot");
    assert.equal(h.rpcCount(), framesBefore, "live-update sends zero RPCs");
  });
});

// --- child view interactions + usage e2e (21-04, INSP-02, SUB-13) ------------

describe("child view interactions + usage e2e (21-04, INSP-02, SUB-13)", () => {
  const postsLast = (posts: Record<string, unknown>[], pred: (p: Record<string, unknown>) => boolean) =>
    [...posts].reverse().find(pred);
  const childText = (t: string): SessionUpdate =>
    ({ sessionUpdate: "agent_message_chunk", messageId: `cm-${t}`, content: { type: "text", text: t } });
  const permission = (sessionId: string, toolCallId: string): RequestPermissionRequest => ({
    sessionId,
    toolCall: { toolCallId, title: `Run ${toolCallId}` },
    options: [
      { optionId: "allow", name: "Allow", kind: "allow_once" as const },
      { optionId: "deny", name: "Deny", kind: "reject_once" as const },
    ],
  });

  it("a child's pending permission renders its card in the child view ONLY — the root view never shows it", async () => {
    const h = loadHostPanel();
    const chatId = await startChat(h);
    const tools = h.toolsFor(chatId);
    await h.receive({ command: "chat/send", chatId, text: "hi" });
    await waitForHost(() => tools.mock.received.prompt.length === 1);
    tools.mock.announceSubagent("s1", "child-1", { title: "Researcher" });
    const childId = await waitForHost(() => h.panel.overview.childIdsByChat()[chatId]?.[0]);
    // Display the child FIRST, then the request arrives — the child view card
    // set re-pushes through the interactions change seam.
    h.panel.overview.activateChild(chatId, childId);
    await flushTwice();
    void tools.mock.requestPermission(permission("child-1", "ct"));
    await waitForHost(() => {
      const p = postsLast(h.posts, (m) => m.t === "interactions") as { interactions?: { childId?: string }[] } | undefined;
      return p?.interactions?.some((c) => c.childId === childId) ? p : undefined;
    });
    const childPush = postsLast(h.posts, (m) => m.t === "interactions") as { interactions?: { childId?: string; interactionId: string }[]; autoApprove?: boolean };
    assert.equal(childPush.interactions!.length, 1, "exactly the child's card");
    assert.equal(childPush.interactions![0]!.childId, childId, "the DTO carries the frozen childId");
    assert.equal(childPush.autoApprove, false, "no auto-approve control in the child view");
    const childInteractionId = childPush.interactions![0]!.interactionId;
    // Return to the root: the SAME request must NOT appear as a root card.
    h.panel.activateChat(chatId, "overview");
    await flushTwice();
    const rootPush = postsLast(h.posts, (m) => m.t === "interactions") as { interactions?: unknown[] };
    assert.equal(rootPush.interactions!.length, 0, "the root view never shows the child's card");
    // And the child card set rides the child re-selection tail.
    h.panel.overview.activateChild(chatId, childId);
    await flushTwice();
    const back = postsLast(h.posts, (m) => m.t === "interactions") as { interactions?: { interactionId: string }[] };
    assert.equal(back.interactions![0]!.interactionId, childInteractionId, "the child tail replays its own card");
  });

  it("answering a child card from the child view resolves EXACTLY ONCE through the transport; a forged owner answer is inert", async () => {
    const h = loadHostPanel();
    const chatId = await startChat(h);
    const tools = h.toolsFor(chatId);
    await h.receive({ command: "chat/send", chatId, text: "hi" });
    await waitForHost(() => tools.mock.received.prompt.length === 1);
    tools.mock.announceSubagent("s1", "child-1", { title: "Researcher" });
    tools.mock.announceSubagent("s1", "child-2", { title: "Sibling" });
    await waitForHost(() => {
      const ids = h.panel.overview.childIdsByChat()[chatId];
      return ids !== undefined && ids.length === 2 ? ids : undefined;
    });
    const childId = h.panel.overview.childIdsByChat()[chatId]![0]!;
    h.panel.overview.activateChild(chatId, childId);
    await flushTwice();
    const answered = tools.mock.requestPermission(permission("child-1", "ct"));
    await waitForHost(() => {
      const p = postsLast(h.posts, (m) => m.t === "interactions") as { interactions?: { interactionId: string }[] } | undefined;
      return p?.interactions?.length === 1 ? p : undefined;
    });
    const interactionId = (postsLast(h.posts, (m) => m.t === "interactions") as { interactions: { interactionId: string }[] }).interactions[0]!.interactionId;
    // A forged answer naming the SIBLING owner dies at the validator — the
    // request stays pending, zero frames.
    await h.receive({ command: "chat/permission-answer", chatId, childId: "c2", interactionId, optionId: "allow" });
    assert.ok(h.log.some((l) => l.includes("does not own")), "forged owner answer rejected at the frozen-owner gate");
    assert.equal(tools.mock.received.cancel.length, 0);
    // The genuine child-targeted answer resolves exactly once; the agent
    // receives it; a duplicate resolve is inert.
    await h.receive({ command: "chat/permission-answer", chatId, childId, interactionId, optionId: "deny" });
    assert.deepEqual(await answered, { outcome: { outcome: "selected", optionId: "deny" } }, "the agent received exactly the user's answer");
    await h.receive({ command: "chat/permission-answer", chatId, childId, interactionId, optionId: "allow" });
    const chat = h.registry.get(chatId)!.chat as never as { pendingInteractions(): { interactionId: string }[] };
    assert.equal(chat.pendingInteractions().length, 0, "the duplicate answer settled nothing new");
    await waitForHost(() => {
      const p = postsLast(h.posts, (m) => m.t === "interactions") as { interactions?: unknown[] } | undefined;
      return p?.interactions?.length === 0 ? p : undefined;
    });
  });

  it("tool/file actions on the child's own items ride the existing gates from the child view", async () => {
    const h = loadHostPanel(undefined, undefined, {
      openLocation: async () => {},
      copyText: async () => {},
    });
    const chatId = await startChat(h);
    const tools = h.toolsFor(chatId);
    await h.receive({ command: "chat/send", chatId, text: "hi" });
    await waitForHost(() => tools.mock.received.prompt.length === 1);
    tools.mock.announceSubagent("s1", "child-1", { title: "Researcher" });
    const childId = await waitForHost(() => h.panel.overview.childIdsByChat()[chatId]?.[0]);
    tools.mock.sendChildUpdate("child-1", {
      sessionUpdate: "tool_call",
      toolCallId: "ct-1",
      title: "Edit file",
      kind: "edit",
      status: "in_progress",
      locations: [{ path: "/w/a.ts", line: 2 }],
      rawInput: { path: "/w/a.ts" },
    });
    h.panel.overview.activateChild(chatId, childId);
    await flushTwice();
    // The supported open-location over the child item validates and runs.
    await h.receive({ command: "tool/open-location", chatId, toolCallId: "ct-1", locationIndex: 0 });
    assert.ok(h.log.every((l) => !l.includes("rejected webview intent")), "the child-item open-location validated");
    // Out-of-range index dies at the same gate — nothing opens.
    await h.receive({ command: "tool/open-location", chatId, toolCallId: "ct-1", locationIndex: 9 });
    assert.ok(h.log.some((l) => l.includes("location index is out of range")), "the gate matrix applies unchanged to child items");
  });

  it("the child view renders its OWN usage and effective directories — independent of the root, read-only (SUB-13)", async () => {
    const h = loadHostPanel();
    const chatId = await startChat(h);
    const tools = h.toolsFor(chatId);
    await h.receive({ command: "chat/send", chatId, text: "hi" });
    await waitForHost(() => tools.mock.received.prompt.length === 1);
    tools.mock.announceSubagent("s1", "child-1", { title: "Researcher" });
    const childId = await waitForHost(() => h.panel.overview.childIdsByChat()[chatId]?.[0]);
    h.panel.overview.activateChild(chatId, childId);
    await flushTwice();
    // The child reports its OWN usage (SUB-13: independent, never summed).
    tools.mock.sendChildUpdate("child-1", { sessionUpdate: "usage_update", used: 7, size: 9, cost: { amount: 0.3, currency: "USD" } });
    // 31-02: live usage is a strip fact — it arrives as a child-facts patch,
    // never a re-presented view.
    await waitForHost(() => {
      const f = postsLast(h.posts, (p) => p.t === "child-facts") as { childId?: string; usage?: { used: number } } | undefined;
      return f?.childId === childId && f.usage?.used === 7 ? f : undefined;
    });
    const facts = postsLast(h.posts, (p) => p.t === "child-facts") as
      { usage: { used: number; size: number; cost?: { amount: number } } | null; usageHistorical: boolean; dirs: { cwd?: string; additionalDirectories?: string[] } };
    assert.deepEqual(facts.usage, { used: 7, size: 9, cost: { amount: 0.3, currency: "USD" } }, "the child's own usage record rides the child-facts patch");
    assert.equal(facts.usageHistorical, false);
    assert.equal(facts.dirs.cwd, h.registry.get(chatId)!.cwd, "the child's effective cwd (inherited) — never the root's usage record");
    // The root's usage stays its own on the root view (independence both ways).
    h.panel.activateChat(chatId, "overview");
    await flushTwice();
    const rootView = postsLast(h.posts, (p) => p.t === "view" && p.view === "show-chat") as { usage?: unknown };
    assert.ok(rootView.usage === null || rootView.usage === undefined, "the root usage is never the child's record");
  });

  it("renderer: the child view renders cards, the owner label and the read-only usage/context footer; no auto-approve control", () => {
    const r = renderer(false);
    r.receive({
      t: "view", view: "show-child", chatId: "root-1", childId: "c1", cwd: "/ws",
      designation: "Subagent · Researcher",
      breadcrumb: [{ label: "Root", chatId: "root-1" }],
      pinnedNotice: "This subagent's work is assigned by Root.",
      cancelPermitted: true, cancelPending: false, historical: false,
      usage: { used: 7, size: 9, cost: { amount: 0.3, currency: "USD" } },
      usageHistorical: false,
      dirs: { cwd: "/ws", additionalDirectories: ["/extra"] },
      draft: null,
    });
    const byId = (id: string) => r.document.getElementById(id);
    assert.ok(byId("interaction-slot"), "the interaction slot renders in the child view");
    assert.ok(byId("child-usage"), "the usage footer line renders");
    assert.equal(byId("child-usage")?.textContent, "Context 7/9 (78%) · $0.3");
    assert.equal(byId("child-dirs")?.textContent, "/ws (+1 directory)");
    // The forbidden root controls stay physically omitted.
    for (const id of ["composer-input", "options-opener", "status-bar"]) {
      assert.equal(byId(id), undefined, `${id} must not exist in the child view`);
    }
    // A child-owned permission card renders through the shared machinery —
    // its answer posts child-targeted, and no auto-approve control exists.
    r.receive({
      t: "interactions", chatId: "root-1", autoApprove: false,
      interactions: [{
        kind: "permission", childId: "c1", interactionId: "pi-1", title: "Run command",
        rawInput: "{}", locations: [{ path: "/w/a.ts", line: 3 }],
        options: [
          { optionId: "allow", name: "Allow", kind: "allow_once" },
          { optionId: "deny", name: "Deny", kind: "reject_once" },
        ],
      }],
      settled: [], settledElicitations: [],
    });
    const plain = (m: Record<string, unknown>) => JSON.parse(JSON.stringify(m)) as Record<string, unknown>;
    const all = function* walk(el: FakeElement): Generator<FakeElement, void, void> {
      for (const child of el.children) {
        yield child;
        yield* walk(child);
      }
    };
    const deny = [...all(r.root as unknown as FakeElement)].find((el) => el.tag === "button" && el.textContent === "Deny");
    assert.ok(deny, "the child card's answer buttons render in the child view");
    deny!.click();
    assert.deepEqual(r.sent.filter((m) => m.command === "chat/permission-answer").map(plain), [
      { command: "chat/permission-answer", chatId: "root-1", childId: "c1", interactionId: "pi-1", optionId: "deny" },
    ], "the answer is child-targeted at the frozen owner");
    assert.ok(!r.sent.some((m) => m.command === "chat/auto-approve-toggle"), "no auto-approve control in the child view");
  });
});

// --- attention surfacing e2e (21-05, ATTN-04/05, INSP-04) ---------------------

describe("attention surfacing e2e (21-05, ATTN-04/05, INSP-04)", () => {
  const postsLast = (posts: Record<string, unknown>[], pred: (p: Record<string, unknown>) => boolean) =>
    [...posts].reverse().find(pred);
  const childText = (t: string): SessionUpdate =>
    ({ sessionUpdate: "agent_message_chunk", messageId: `am-${t}`, content: { type: "text", text: t } });

  it("Find conversation lists known children with ancestor context; picking one opens the child at ZERO RPCs", async () => {
    let picked: unknown;
    const h = loadHostPanel(undefined, undefined, { pickResult: () => picked });
    const chatId = await startChat(h);
    const tools = h.toolsFor(chatId);
    await h.receive({ command: "chat/send", chatId, text: "hi" });
    await waitForHost(() => tools.mock.received.prompt.length === 1);
    await flushTwice(); // settle the turn before announcing (a generation retire mid-announcement drops tree facts)
    tools.mock.announceSubagent("s1", "child-1", { title: "Researcher", state: { state: "running" } });
    await waitForHost(() => (h.panel.overview.childIdsByChat()[chatId] ?? []).length === 1);
    tools.mock.announceSubagent("child-1", "grandchild-1", { title: "Deep", state: { state: "running" } });
    // The child-change debounce coalesces the tree facts into one publish; the
    // snapshot read must see both rows stable before the picker lists them.
    await waitForHost(() => (h.panel.overview.snapshot().cards[0]?.children?.length ?? 0) === 2);
    await flushTwice();
    const framesBefore = h.rpcCount();
    // First pick: read the listing (no pick yet — the harness resolves immediately
    // with the CURRENT picked value, so a listing pass picks nothing).
    await h.panel.commands.switchChat();
    const items = h.quickPicks.at(-1) as { label: string; detail: string; chatId: string; childId?: string }[];
    assert.equal(items.length, 3, "root + two children");
    const root = items.find((i) => i.childId === undefined)!;
    const child = items.find((i) => i.childId !== undefined && i.label === "Researcher")!;
    const grandchild = items.find((i) => i.childId !== undefined && i.label === "Deep")!;
    assert.ok(root, "the root still lists");
    assert.equal(child.chatId, chatId, "the root chatId owns the child items");
    assert.equal(child.childId, h.panel.overview.childIdsByChat()[chatId]![0], "the child item targets its childId");
    assert.ok(grandchild.detail.includes("›"), `child detail carries ancestor context: ${grandchild.detail}`);
    assert.ok(grandchild.detail.includes("Researcher"), "grandchild detail names its parent");
    // Second pick: choose the grandchild — reveal + open at zero protocol frames.
    picked = grandchild;
    await h.panel.commands.switchChat();
    await flushTwice();
    const view = postsLast(h.posts, (p) => p.t === "view" && p.view === "show-child") as { childId?: string } | undefined;
    assert.ok(view, "the child view opened");
    assert.equal(view!.childId, grandchild.childId, "the PICKED child opened (its own childId, not its parent)");
    assert.equal(h.rpcCount(), framesBefore, "the Find pick sends zero ACP RPCs");
  });

  it("a stale Find pick (child retired between listing and pick) is inert — no view change, zero frames", async () => {
    let picked: unknown;
    const h = loadHostPanel(undefined, undefined, { pickResult: () => picked });
    const chatId = await startChat(h);
    const tools = h.toolsFor(chatId);
    await h.receive({ command: "chat/send", chatId, text: "hi" });
    await waitForHost(() => tools.mock.received.prompt.length === 1);
    await flushTwice(); // settle the turn before announcing (a generation retire mid-announcement drops tree facts)
    tools.mock.announceSubagent("s1", "child-1", { title: "Researcher" });
    await waitForHost(() => h.panel.overview.childIdsByChat()[chatId]?.length === 1);
    await h.panel.commands.switchChat();
    const items = h.quickPicks.at(-1) as { childId?: string }[];
    const childItem = items.find((i) => i.childId !== undefined)!;
    // The child retires between the listing and the pick (stale payload).
    tools.mock.announceSubagent("s1", "child-1", { state: { state: "idle", stopReason: "endTurn" } });
    await flushTwice();
    const framesBefore = h.rpcCount();
    const viewsBefore = h.posts.filter((p) => p.t === "view").length;
    picked = childItem;
    // Second pass: actually dispatch the stale pick (the first pass only
    // listed the children) — the retired child must be inert here.
    await h.panel.commands.switchChat();
    await flushTwice();
    assert.equal(h.rpcCount(), framesBefore, "a stale pick sends zero frames");
    assert.equal(h.posts.filter((p) => p.t === "view").length, viewsBefore, "a stale pick presents nothing");
  });

  it("next-input with ONLY a descendant pending opens the child transcript (ATTN-05 wiring)", async () => {
    const h = loadHostPanel();
    const chatId = await startChat(h);
    const tools = h.toolsFor(chatId);
    await h.receive({ command: "chat/send", chatId, text: "hi" });
    await waitForHost(() => tools.mock.received.prompt.length === 1);
    await flushTwice(); // settle the turn before announcing (a generation retire mid-announcement drops tree facts)
    tools.mock.announceSubagent("s1", "child-1", { title: "Researcher" });
    const childId = await waitForHost(() => h.panel.overview.childIdsByChat()[chatId]?.[0]);
    // A child-owned pending permission — the ROOT stays idle with no own cards.
    void tools.mock.requestPermission({
      sessionId: "child-1",
      toolCall: { toolCallId: "ct", title: "Run ct" },
      options: [
        { optionId: "allow", name: "Allow", kind: "allow_once" as const },
        { optionId: "deny", name: "Deny", kind: "reject_once" as const },
      ],
    });
    await waitForHost(() => {
      const row = (h.panel.overview.snapshot() as unknown as { cards?: { children?: { childId: string; needsInput: boolean }[] }[] })
        .cards?.[0]?.children?.find((c) => c.childId === childId);
      return row?.needsInput === true ? row : undefined;
    });
    const framesBefore = h.rpcCount();
    h.panel.overviewActions.nextInput();
    await flushTwice();
    const view = postsLast(h.posts, (p) => p.t === "view" && p.view === "show-child") as { childId?: string } | undefined;
    assert.ok(view, "next-input opened a child transcript");
    assert.equal(view!.childId, childId, "the DESCENDANT-owned request was reached");
    assert.equal(h.rpcCount(), framesBefore, "next-input sends zero RPCs");
  });

  it("a child change while the child is NOT displayed flags its unread; displaying it clears (ATTN-04 e2e)", async () => {
    const h = loadHostPanel();
    const chatId = await startChat(h);
    const tools = h.toolsFor(chatId);
    await h.receive({ command: "chat/send", chatId, text: "hi" });
    await waitForHost(() => tools.mock.received.prompt.length === 1);
    await flushTwice(); // settle the turn before announcing (a generation retire mid-announcement drops tree facts)
    tools.mock.announceSubagent("s1", "child-1", { title: "Researcher" });
    const childId = await waitForHost(() => h.panel.overview.childIdsByChat()[chatId]?.[0]);
    // Root displayed — the child's change flags it unread (row dot + summary).
    tools.mock.sendChildUpdate("child-1", childText("unseen child work"));
    await waitForHost(() => {
      const row = (h.panel.overview.snapshot() as unknown as { cards?: { children?: { childId: string; unread: boolean }[]; descendantSummary?: string }[] })
        .cards?.[0]?.children?.find((c) => c.childId === childId);
      return row?.unread === true ? row : undefined;
    });
    const summary = (h.panel.overview.snapshot() as unknown as { cards?: { descendantSummary?: string }[] }).cards?.[0]?.descendantSummary;
    assert.equal(summary, "1 with new activity", "the parent card summarizes descendant unread");
    // Display the child — the strict predicate clears it.
    h.panel.overview.activateChild(chatId, childId);
    await flushTwice();
    await waitForHost(() => {
      const row = (h.panel.overview.snapshot() as unknown as { cards?: { children?: { childId: string; unread: boolean }[]; descendantSummary?: string }[] })
        .cards?.[0]?.children?.find((c) => c.childId === childId);
      return row?.unread === false ? row : undefined;
    });
    const after = (h.panel.overview.snapshot() as unknown as { cards?: { descendantSummary?: string }[] }).cards?.[0]?.descendantSummary;
    assert.equal(after, undefined, "the summary row collapsed");
    // Return to the ROOT view first — a change on the DISPLAYED child never
    // re-flags; from the root view the child's next change flags again.
    h.panel.activateChat(chatId, "overview");
    await flushTwice();
    tools.mock.sendChildUpdate("child-1", childText("more unseen work"));
    await waitForHost(() => {
      const row = (h.panel.overview.snapshot() as unknown as { cards?: { children?: { childId: string; unread: boolean }[] }[] })
        .cards?.[0]?.children?.find((c) => c.childId === childId);
      return row?.unread === true ? row : undefined;
    });
    await flushTwice();
    const rowAfterRootView = (h.panel.overview.snapshot() as unknown as { cards?: { children?: { childId: string; unread: boolean }[] }[] })
      .cards?.[0]?.children?.find((c) => c.childId === childId);
    assert.equal(rowAfterRootView?.unread, true, "viewing the root NEVER clears child unread (ATTN-04)");
  });
});
