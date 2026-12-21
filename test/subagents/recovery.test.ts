// 23-01 (RCVY-02, T-23-01): Wave-0 recovery suite — the invalidation sweep
// truth table. One sweep on the generation owner clears every child's
// confirmations and mutation grants at connection loss / load-resume start;
// observed history stays historical; the new generation re-establishes each
// complete ancestor chain before live child traffic routes.
//
// Harness discipline (sessionTreeRouting.e2e.test.ts pattern): production
// connection path, serialized-frame emitters only, dispose in finally.
//
// Reachable load/resume-start path with live children: reconnect() →
// restoreOnReconnect (auth-gated session/load) → authenticate →
// retryEstablishment() → restoreOnReconnect again — the sweep must fire at
// the START of the retried restore, before the RPC. (loadExisting on a
// started chat throws "chat already started"; openExisting is the unstarted
// path and can never have children — see 23-RESEARCH A3.)

import assert from "node:assert/strict";
import type { RequestPermissionRequest, SessionUpdate } from "@agentclientprotocol/sdk/unstable";
import { makeTreeFixture, waitFor } from "../support/sessionTreeHarness.js";
import { createMockAgent, DEFAULT_INITIALIZE_RESPONSE } from "../mocks/agent.js";

const text = (t: string): SessionUpdate =>
  ({ sessionUpdate: "agent_message_chunk", messageId: `m-${t}`, content: { type: "text", text: t } });

const permission: RequestPermissionRequest = {
  sessionId: "child-1",
  toolCall: { toolCallId: "t1", title: "Sandbox" },
  options: [
    { optionId: "allow", name: "Allow", kind: "allow_once" },
    { optionId: "deny", name: "Deny", kind: "reject_once" },
  ],
};

/** loadSession advertised (restoration plan = load) + an auth gate on
 * session/load — the reachable retriable restore. */
const LOAD_AUTH_CAPS = {
  ...DEFAULT_INITIALIZE_RESPONSE,
  agentCapabilities: { loadSession: true },
};
const RESUME_CAPS = {
  ...DEFAULT_INITIALIZE_RESPONSE,
  agentCapabilities: { sessionCapabilities: { resume: {} } },
};
const LOAD_CAPS = {
  ...DEFAULT_INITIALIZE_RESPONSE,
  agentCapabilities: { loadSession: true },
};

describe("recovery sweep e2e (23-01, RCVY-02)", () => {
  it("the sweep at load/resume start invalidates grants, nodes and the router, and settles pending child requests exactly once", async () => {
    const mock = createMockAgent({
      initialize: LOAD_AUTH_CAPS,
      auth: { methods: [{ id: "mock-login", name: "Mock login" }], gated: ["session/load"] },
    });
    const f = makeTreeFixture(mock, "sweep-1");
    try {
      await f.chat.start();
      await f.chat.prompt("root turn"); // session s1 on generation 1
      // Connection loss (reconnect) retires generation 1 through the existing
      // path; the restore is auth-gated, so the session stays bound to the
      // new generation with a retained reconnect-restore intent.
      await f.chat.reconnect();
      await waitFor(() => f.chat.state().binding.state === "auth-required", "auth-gated restore retains the intent");
      // While the restore is pending, the agent (re)announces a child on the
      // live generation — pre-restore announcements are today's live path
      // (RCVY-03 staging is a later plan); here it gives the sweep real state.
      f.mock.announceSubagent("s1", "child-1", { state: { state: "running" }, capabilities: { cancel: {} } });
      await waitFor(() => f.chat.childNodes().some((c) => !c.snapshot().historical), "live child on the restoring generation");
      const live = () => f.chat.childNodes().find((c) => !c.snapshot().historical)!;
      f.mock.sendChildUpdate("child-1", text("child works"));
      await waitFor(() => live().snapshot().items.length > 0, "child streamed item");
      // A pending cancel grant AND a pending permission request on the child.
      assert.equal(f.chat.cancelChildWork(live().childId).kind, "sent");
      assert.equal(live().cancelPending(), true, "pending cancel grant armed");
      const permissionP = f.mock.requestPermission(permission);
      await waitFor(() => f.chat.pendingInteractions().length === 1, "child pending permission card");
      assert.equal(f.mock.received.cancel.length, 1, "exactly one wire cancel before the sweep");

      // SWEEP: the retried restore (load/resume start) must sweep the child
      // state BEFORE the RPC.
      await f.chat.authenticate("mock-login");
      await f.chat.retryEstablishment();
      // The pending child request settled exactly once, cancelled.
      await waitFor(() => f.chat.pendingInteractions().length === 0, "sweep settles pending child requests");
      assert.deepEqual(await permissionP, { outcome: { outcome: "cancelled" } });
      // Every child node reports historical; the recorded outcome survives.
      for (const node of f.chat.childNodes()) {
        assert.equal(node.snapshot().historical, true, "swept node is historical");
        assert.equal(node.cancelPending(), false, "swept node's pending-cancel flag cleared");
      }
      assert.ok(
        f.chat.childNodes().some((c) => c.snapshot().items.some((i) => i.type === "agent" && i.text === "child works")),
        "recorded child outcome survives the sweep",
      );
      // Capabilities are gone from the live table — no grant survives.
      // 261107-bpt: the swept (retired) child stays visible — the root's
      // inactive partition carries its row, historical, grantless.
      const sweptChildId = f.chat.childNodes()[0]!.childId;
      const sweptGroup = f.chat.subagentTree().groups.find((g) => g.parentSessionId === "s1");
      assert.ok(sweptGroup, "the parent group survives the sweep");
      const sweptRows = [...sweptGroup!.rows, ...(sweptGroup!.idleRows ?? [])].filter((r) => r.childId === sweptChildId);
      assert.equal(sweptRows.length, 1, "exactly one row form for the swept child");
      assert.equal(sweptRows[0]!.historical, true, "the swept child's row is historical");
      assert.equal(sweptRows[0]!.cancelPermitted, false, "the swept row carries no cancel grant");
      assert.equal(Object.keys(sweptRows[0]!).includes("stateLabel"), false, "a swept non-idle row renders no state label");
      assert.equal(sweptGroup!.idleGroup?.childIds.includes(sweptChildId), true, "the swept child lives in the inactive partition, never the main one");
      assert.equal(f.chat.cancelChildWork(sweptChildId).kind, "refused", "no cancel grant survives the sweep");
      // The routing table is invalidated wholesale: a stale child frame is
      // diagnosed, never reduced into any timeline.
      f.mock.sendChildUpdate("child-1", text("ghost of child"));
      await waitFor(() => (f.chat.treeDiagnostics()["unannounced-traffic"]?.count ?? 0) >= 1, "stale child frame diagnosed");
      assert.equal(
        f.chat.childNodes().every((n) => !n.snapshot().items.some((i) => "text" in i && i.text === "ghost of child")),
        true,
        "stale-generation child frame reduced nowhere",
      );
      assert.equal(
        f.chat.snapshot().items.some((i) => "text" in i && i.text === "ghost of child"),
        false,
        "stale child frame never reaches the root timeline",
      );
      // The sweep itself sends no child session/cancel; both load attempts
      // target the root session id.
      assert.equal(f.mock.received.cancel.length, 1, "the sweep adds no child cancel frames");
      assert.deepEqual(f.mock.received.load.map((p) => p.sessionId), ["s1", "s1"]);
    } finally {
      await f.dispose();
    }
  });

  it("the sweep on a chat with zero children is a no-op — no throw, subsequent root flow unaffected", async () => {
    // (a) load-start on an unstarted chat (runEstablishment path).
    const a = makeTreeFixture(createMockAgent({ initialize: LOAD_CAPS }), "sweep-empty-load");
    try {
      await a.chat.loadExisting("s1"); // must not throw
      assert.equal(a.chat.childNodes().length, 0, "still no children");
      assert.equal(a.chat.state().binding.state, "established");
      a.mock.emitSessionUpdate("s1", text("root after load"));
      await waitFor(
        () => a.chat.snapshot().items.some((i) => i.type === "agent" && i.text === "root after load"),
        "root timeline keeps reducing after the no-op load sweep",
      );
    } finally {
      await a.dispose();
    }
    // (b) reconnect restore on a started zero-children chat (restoreOnReconnect path).
    const b = makeTreeFixture(createMockAgent({ initialize: RESUME_CAPS }), "sweep-empty-resume");
    try {
      await b.chat.start();
      await b.chat.prompt("root turn");
      await b.chat.reconnect(); // must not throw
      assert.equal(b.chat.childNodes().length, 0, "still no children");
      assert.equal(b.chat.state().binding.state, "established");
      b.mock.emitSessionUpdate("s1", text("root after resume"));
      await waitFor(
        () => b.chat.snapshot().items.some((i) => i.type === "agent" && i.text === "root after resume"),
        "root timeline keeps reducing after the no-op restore sweep",
      );
    } finally {
      await b.dispose();
    }
  });

  it("an already-settled child request is not re-settled by the sweep (idempotency)", async () => {
    const f = makeTreeFixture(undefined, "sweep-idempotent");
    try {
      await f.chat.start();
      await f.chat.prompt("root turn");
      f.mock.announceSubagent("s1", "child-1", { state: { state: "running" } });
      await waitFor(() => f.chat.childNodes().length === 1, "child announced");
      // The child's request settles BEFORE the sweep (ordinary user answer).
      const permissionP = f.mock.requestPermission(permission);
      await waitFor(() => f.chat.pendingInteractions().length === 1, "card pending");
      const card = f.chat.pendingInteractions()[0]!;
      assert.equal(
        f.chat.resolveInteraction(card.interactionId, { outcome: { outcome: "selected", optionId: "allow" } }),
        true,
      );
      assert.deepEqual(await permissionP, { outcome: { outcome: "selected", optionId: "allow" } });
      // The sweep (connection-loss retire) must not re-settle anything.
      await f.chat.close();
      assert.equal(f.chat.pendingInteractions().length, 0);
      const answered = f.chat.answeredPermissions();
      assert.equal(answered.length, 1, "the settled audit record survives the sweep untouched");
      assert.equal(answered[0]!.outcome, "answered");
      assert.equal(f.mock.received.cancel.length, 0, "nothing to settle — no child cancel frames");
    } finally {
      await f.dispose();
    }
  });

  it("children are never directly loaded/resumed — every load/resume RPC carries the root session id only", async () => {
    // Resume: reconnect restoration on a chat with a live child.
    const r = makeTreeFixture(createMockAgent({ initialize: RESUME_CAPS }), "no-child-rpc-resume");
    try {
      await r.chat.start();
      await r.chat.prompt("root turn");
      r.mock.announceSubagent("s1", "child-1", { state: { state: "running" } });
      await waitFor(() => r.chat.childNodes().length === 1, "child announced");
      await r.chat.reconnect();
      await waitFor(() => r.mock.received.resume.length === 1, "one session/resume observed");
      const childIds = new Set(r.chat.childNodes().map((c) => c.childSessionId));
      assert.deepEqual(r.mock.received.resume, [{ sessionId: "s1", cwd: "/ws", mcpServers: [] }], "resume targets the root session id");
      assert.equal(r.mock.received.resume.some((p) => p.sessionId !== undefined && childIds.has(p.sessionId)), false);
    } finally {
      await r.dispose();
    }
    // Load: reconnect restoration on a chat with a live child.
    const l = makeTreeFixture(createMockAgent({ initialize: LOAD_CAPS }), "no-child-rpc-load");
    try {
      await l.chat.start();
      await l.chat.prompt("root turn");
      l.mock.announceSubagent("s1", "child-1", { state: { state: "running" } });
      await waitFor(() => l.chat.childNodes().length === 1, "child announced");
      await l.chat.reconnect();
      await waitFor(() => l.mock.received.load.length === 1, "one session/load observed");
      const childIds = new Set(l.chat.childNodes().map((c) => c.childSessionId));
      assert.deepEqual(l.mock.received.load, [{ sessionId: "s1", cwd: "/ws", mcpServers: [] }], "load targets the root session id");
      assert.equal(l.mock.received.load.some((p) => p.sessionId !== undefined && childIds.has(p.sessionId)), false);
    } finally {
      await l.dispose();
    }
  });
});

describe("restoring gate e2e (23-02, RCVY-03/04)", () => {
  /** Defers the load/resume handler until the test releases it — replayed
   * frames inside the window are PRE-response by construction. */
  const deferredLoad = () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    return {
      release,
      loadSession: () => gate.then(() => ({})),
      resumeSession: () => gate.then(() => ({})),
    };
  };

  /** Reconnect-retire-retained-candidate fixture: a child lives on gen 1,
   * generation 2's restore is deferred, and the agent replays the child's
   * announcement (same chain → retained-candidate continuation, TREE-04). */
  const restoringFixture = (
    caps: typeof LOAD_AUTH_CAPS,
    chatId: string,
    auth?: NonNullable<Parameters<typeof createMockAgent>[0]>["auth"],
  ) => {
    const d = deferredLoad();
    const mock = createMockAgent({ initialize: caps, auth, loadSession: d.loadSession, resumeSession: d.resumeSession });
    const f = makeTreeFixture(mock, chatId);
    return { f, d };
  };

  const rowFor = (f: ReturnType<typeof makeTreeFixture>, childId: string) =>
    f.chat.subagentTree().groups.flatMap((g) => [...g.rows, ...(g.idleRows ?? [])]).find((r) => r.childId === childId);

  it("RCVY-03: a replayed subagent_update before the load response is historical — pending identity, no cancel grant, no markCurrent", async () => {
    // loadSession advertised + auth-gated: the restore is reachable and
    // deferrable through the retriable reconnect-restore path (A3).
    const { f, d } = restoringFixture(LOAD_AUTH_CAPS, "gate-pending", {
      methods: [{ id: "mock-login", name: "Mock login" }],
      gated: ["session/load"],
    });
    try {
      await f.chat.start();
      await f.chat.prompt("root turn");
      // The generation-1 child whose identity continues across the retire.
      f.mock.announceSubagent("s1", "child-1", { state: { state: "running" }, capabilities: { cancel: {} } });
      await waitFor(() => f.chat.subagentTree().groups.length === 1, "live child row on generation 1");
      // Connection loss: retire → retained candidate; auth-gated restore.
      await f.chat.reconnect();
      await waitFor(() => f.chat.state().binding.state === "auth-required", "restore gated on auth");
      // Clear the gate and START the retried restore — the deferred handler
      // holds the response, so the replay below is pre-response by construction.
      await f.chat.authenticate("mock-login");
      const retry = f.chat.retryEstablishment();
      await waitFor(() => f.mock.received.load.length === 2, "second load RPC in flight");
      // Replay the announcement BEFORE the response: the deferred handler is
      // still pending, so this frame is pre-response by construction.
      f.mock.announceSubagent("s1", "child-1", { state: { state: "running" }, capabilities: { cancel: {} } });
      await waitFor(
        () => f.chat.subagentTree().groups.some((g) => [...g.rows, ...(g.idleRows ?? [])].some((r) => r.sessionId === "child-1")),
        "replay reached the tree",
      );
      // The retained candidate must be HISTORICAL + pending here — the live bug
      // (chatAggregate markCurrent on announcement) fails these three.
      const nodes = f.chat.childNodes().filter((n) => n.childSessionId === "child-1");
      assert.equal(nodes.length, 1, "retained-identity continuation — the replay never duplicates the node");
      const node = nodes[0]!;
      assert.equal(node.snapshot().historical, true, "pre-response replay never promotes a node to current");
      assert.equal(f.chat.cancelChildWork(node.childId).kind, "refused", "no mutation grant before success");
      d.release();
      await retry;
      await waitFor(() => f.chat.state().binding.state === "established", "restore committed");
      // Owned success: identity committed, node current, controls gated only
      // by the fresh record's state (no replayed capability grant needed).
      const after = f.chat.childNodes().filter((n) => n.childSessionId === "child-1")[0]!;
      assert.equal(after.snapshot().historical, false, "owned success marks the candidate current");
    } finally {
      await f.dispose();
    }
  });

  it("RCVY-03: the pending candidate's cancel stays refused until owned success — restore-pending, never a replayed grant", async () => {
    const d = deferredLoad();
    const mock = createMockAgent({
      initialize: RESUME_CAPS,
      ...d,
    });
    const f = makeTreeFixture(mock, "gate-cancel");
    try {
      await f.chat.start();
      await f.chat.prompt("root turn");
      f.mock.announceSubagent("s1", "child-1", { state: { state: "running" }, capabilities: { cancel: {} } });
      await waitFor(() => f.chat.childNodes().length === 1, "gen-1 child exists");
      await waitFor(() => f.chat.cancelChildWork(f.chat.childNodes()[0]!.childId).kind === "sent", "gen-1 grant works");
      // Resume advertised → the deferred restore holds the response in
      // flight; the replay below lands inside the window.
      const reconnected = f.chat.reconnect();
      await waitFor(() => f.mock.received.resume.length === 1, "resume RPC in flight");
      f.mock.announceSubagent("s1", "child-1", { state: { state: "running" }, capabilities: { cancel: {} } });
      await waitFor(
        () => f.chat.subagentTree().groups.some((g) => [...g.rows, ...(g.idleRows ?? [])].some((r) => r.sessionId === "child-1")),
        "replay reached the tree",
      );
      const nodes = f.chat.childNodes().filter((n) => n.childSessionId === "child-1");
      assert.equal(nodes.length, 1, "one candidate node — retained identity, no duplicate");
      const node = nodes[0]!;
      assert.equal(node.snapshot().historical, true, "candidate stays historical pre-response");
      // The refusal while pending must be the restore-pending reason — the
      // replayed capability grant alone never authorizes (cancellation.ts
      // spec order: restore success precedes capability).
      assert.equal(f.chat.cancelChildWork(node.childId).kind, "refused", "pending restore refuses cancel");
      d.release();
      await reconnected;
      await waitFor(() => f.chat.state().binding.state === "established", "resume committed");
      const committed = f.chat.childNodes().filter((n) => n.childSessionId === "child-1")[0]!;
      assert.equal(committed.snapshot().historical, false, "committed candidate is current");
      assert.equal(
        f.chat.cancelChildWork(committed.childId).kind,
        "sent",
        "owned success re-enables controls — the committed record's fresh cancel grant is live again",
      );
    } finally {
      await f.dispose();
    }
  });

  it("RCVY-03: a historical cancel grant never revives — retire + replay + patch with capabilities omitted", async () => {
    const f = makeTreeFixture(createMockAgent({ initialize: RESUME_CAPS }), "grants-never-revive");
    try {
      await f.chat.start();
      await f.chat.prompt("root turn");
      f.mock.announceSubagent("s1", "child-1", { state: { state: "running" }, capabilities: { cancel: {} } });
      await waitFor(() => f.chat.childNodes().length === 1, "gen-1 child exists");
      const node = f.chat.childNodes()[0]!;
      await waitFor(() => f.chat.cancelChildWork(node.childId).kind === "sent", "gen-1 grant");
      // Retire (connection loss) — the grant dies with the generation.
      await f.chat.reconnect();
      await waitFor(() => f.chat.state().binding.state === "established", "reconnected");
      // Stabilize: this replay is the fresh-generation record (post-response).
      // Replayed announcement WITHOUT capabilities, then a patch that also
      // omits them — the fresh record starts capabilities: undefined and no
      // omitted-field patch can merge the retained table's grant back in.
      f.mock.announceSubagent("s1", "child-1", { state: { state: "running" } });
      await waitFor(
        () => f.chat.subagentTree().groups.some((g) => [...g.rows, ...(g.idleRows ?? [])].some((r) => r.sessionId === "child-1")),
        "record rebuilt",
      );
      f.mock.announceSubagent("s1", "child-1", { title: "still no grant" });
      await waitFor(
        () => f.chat.subagentTree().groups.some((g) => [...g.rows, ...(g.idleRows ?? [])].some((r) => r.title === "still no grant")),
        "patch applied",
      );
      const rows = f.chat.subagentTree().groups.flatMap((g) => [...g.rows, ...(g.idleRows ?? [])]).filter((r) => r.sessionId === "child-1");
      assert.equal(rows.length, 1, "exactly one row for the replayed child");
      const row = rows[0]!;
      assert.equal(
        f.chat.cancelChildWork(row.childId).kind,
        "refused",
        "historical grant never revives via patch omission",
      );
      // The overview row agrees — no cancel control for the fresh record.
      assert.equal(row.cancelPermitted, false, "row projects no cancel control");
    } finally {
      await f.dispose();
    }
  });

  it("RCVY-04: resume observations before AND after the response stage with the attempt; a failed resume invalidates them", async () => {
    const fail: () => never = () => {
      const error = new Error("resume rejected") as Error & { code?: number };
      error.code = -32000;
      throw error;
    };
    const mock = createMockAgent({
      initialize: RESUME_CAPS,
      resumeSession: () => {
        fail();
      },
    });
    const f = makeTreeFixture(mock, "resume-fail");
    try {
      await f.chat.start();
      await f.chat.prompt("root turn");
      f.mock.announceSubagent("s1", "child-1", { state: { state: "running" } });
      await waitFor(() => f.chat.childNodes().length === 1, "gen-1 child");
      const usage = { sessionUpdate: "usage_update", used: 10, size: 100 } as never;
      f.mock.sendChildUpdate("child-1", usage);
      await waitFor(() => f.chat.childNodes()[0]!.usageRecord().reported === true, "gen-1 usage observed");
      // The failed resume: the replayed observation frames (pre-response by
      // construction) stage with the attempt, then die with it.
      await f.chat.reconnect();
      await waitFor(() => f.chat.state().binding.state === "failed-open", "resume failed");
      f.mock.sendChildUpdate("child-1", usage);
      f.mock.announceSubagent("s1", "child-1", { state: { state: "running" }, capabilities: { cancel: {} } });
      await waitFor(() => f.chat.state().binding.state === "failed-open", "still failed");
      // Invalidated: the staged observation holds no LIVE capability and the
      // node never presents the failed attempt's frames as current state.
      const node = f.chat.childNodes()[0]!;
      assert.equal(node.snapshot().historical, true, "failed-resume staged frames never mark a node current");
      assert.equal(f.chat.cancelChildWork(node.childId).kind, "refused", "staged observation carries no live capability");
      assert.equal(f.chat.pendingInteractions().length, 0, "no staged request is actionable");
    } finally {
      await f.dispose();
    }
  });

  it("RCVY-03: duplicate replay of the same announcement merges — exactly one child, no double-append", async () => {
    const d = deferredLoad();
    const f = makeTreeFixture(
      createMockAgent({ initialize: RESUME_CAPS, loadSession: d.loadSession, resumeSession: d.resumeSession }),
      "replay-dedupe",
    );
    try {
      await f.chat.start();
      await f.chat.prompt("root turn");
      f.mock.announceSubagent("s1", "child-1", { state: { state: "running" } });
      await waitFor(() => f.chat.childNodes().length === 1, "announced");
      // Gen-2 restore in flight (resume advertised, deferred handler) —
      // BOTH replays land inside the pre-response window, as a real replay
      // burst does; the second must merge with the first (idempotent).
      const reconnected = f.chat.reconnect();
      await waitFor(() => f.mock.received.resume.length === 1, "resume RPC in flight");
      // Replay the SAME announcement twice — same session id, same chain.
      f.mock.announceSubagent("s1", "child-1", { state: { state: "running" } });
      f.mock.announceSubagent("s1", "child-1", { state: { state: "running" } });
      await waitFor(
        () => f.chat.subagentTree().groups.some((g) => [...g.rows, ...(g.idleRows ?? [])].some((r) => r.sessionId === "child-1")),
        "candidate exists",
      );
      const bySession = new Set(f.chat.childNodes().map((c) => c.childSessionId));
      assert.equal(bySession.has("child-1"), true, "child session present");
      d.release();
      await reconnected;
      const rows = f.chat.subagentTree().groups.flatMap((g) => [...g.rows, ...(g.idleRows ?? [])]);
      assert.equal(rows.filter((r) => r.sessionId === "child-1").length, 1, "exactly one row — no double-append");
      assert.equal(f.chat.childNodes().filter((c) => c.childSessionId === "child-1").length, 1, "exactly one node — no double-append");
    } finally {
      await f.dispose();
    }
  });

  it("261107-bpt: a running child retired by the sweep with NO replay stays in the root's inactive group", async () => {
    const { f } = restoringFixture(LOAD_AUTH_CAPS, "sweep-no-replay", {
      methods: [{ id: "mock-login", name: "Mock login" }],
      gated: ["session/load"],
    });
    try {
      await f.chat.start();
      await f.chat.prompt("root turn");
      f.mock.announceSubagent("s1", "child-1", { state: { state: "running" }, capabilities: { cancel: {} } });
      await waitFor(() => f.chat.subagentTree().groups.length === 1, "live child row on generation 1");
      await f.chat.reconnect();
      await waitFor(() => f.chat.state().binding.state === "auth-required", "restore gated (sweep fired)");
      const group = f.chat.subagentTree().groups.find((g) => g.parentSessionId === "s1");
      assert.ok(group, "the parent group survives the sweep");
      assert.deepEqual(group.idleGroup?.childIds, ["c1"], "the retired running child is an inactive member of the root group");
      const rows = [...group.rows, ...(group.idleRows ?? [])].filter((r) => r.childId === "c1");
      assert.equal(rows.length, 1, "exactly one row form");
      assert.equal(rows[0]!.historical, true, "the swept row is labeled historical");
      assert.equal(rows[0]!.cancelPermitted, false, "no cancel grant on a swept row");
    } finally {
      await f.dispose();
    }
  });

  it("261107-bpt: an association-only replay inside the restore window never erases retained idle evidence", async () => {
    const { f, d } = restoringFixture(LOAD_AUTH_CAPS, "idle-evidence-replay", {
      methods: [{ id: "mock-login", name: "Mock login" }],
      gated: ["session/load"],
    });
    const rootGroup = () => f.chat.subagentTree().groups.find((g) => g.parentSessionId === "s1");
    try {
      await f.chat.start();
      await f.chat.prompt("root turn");
      f.mock.announceSubagent("s1", "child-1", { title: "Finisher", state: { state: "idle", stopReason: "end_turn" } });
      await waitFor(() => rootGroup()?.idleGroup?.childIds.join() === "c1", "grouped on its confirmed idle outcome");
      await f.chat.reconnect();
      await waitFor(() => f.chat.state().binding.state === "auth-required", "restore gated");
      await f.chat.authenticate("mock-login");
      const retry = f.chat.retryEstablishment();
      await waitFor(() => f.mock.received.load.length === 2, "retry load in flight");
      // Association-only replay — NO state field: the retained idle evidence
      // must survive (never unconfirmed), and the row stays in the group.
      f.mock.announceSubagent("s1", "child-1", { title: "Finisher" });
      await waitFor(() => rootGroup()?.idleRows?.some((r) => r.childId === "c1" && r.stateLabel === "Idle · finished") === true, "retained idle evidence survives the state-less replay");
      const replayed = rootGroup()!.idleRows!.find((r) => r.childId === "c1")!;
      assert.equal(replayed.historical, true, "pre-response replay keeps the node historical");
      d.release();
      await retry;
      await waitFor(() => f.chat.state().binding.state === "established", "restore committed");
      const after = rootGroup()!;
      assert.equal(after.idleGroup?.childIds.includes("c1"), true, "still an inactive member after the commit");
      assert.equal(after.idleRows?.find((r) => r.childId === "c1")!.stateLabel, "Idle · finished", "the committed row keeps its idle outcome label");
    } finally {
      d.release();
      await f.dispose();
    }
  });

  it("261107-bpt: a restore replay carrying only the association joins the inactive partition with no cancel grant", async () => {
    const { f, d } = restoringFixture(LOAD_AUTH_CAPS, "assoc-only-replay", {
      methods: [{ id: "mock-login", name: "Mock login" }],
      gated: ["session/load"],
    });
    try {
      await f.chat.start();
      await f.chat.prompt("root turn");
      await f.chat.reconnect();
      await waitFor(() => f.chat.state().binding.state === "auth-required", "restore gated");
      await f.chat.authenticate("mock-login");
      const retry = f.chat.retryEstablishment();
      await waitFor(() => f.mock.received.load.length === 2, "retry load in flight");
      // The child is FIRST announced inside the restore window — association
      // only, even with a replayed capability grant.
      f.mock.announceSubagent("s1", "child-1", { title: "Ghost", capabilities: { cancel: {} } });
      await waitFor(
        () => f.chat.subagentTree().groups.some((g) => (g.idleRows ?? []).some((r) => r.sessionId === "child-1")),
        "the replayed child is an inactive member",
      );
      assert.equal(
        f.chat.subagentTree().groups.some((g) => g.rows.some((r) => r.sessionId === "child-1")),
        false,
        "never a main-partition row",
      );
      const row = f.chat.subagentTree().groups.flatMap((g) => g.idleRows ?? []).find((r) => r.sessionId === "child-1")!;
      assert.equal(row.cancelPermitted, false, "a replay inside the window carries no cancel grant");
      assert.equal(Object.keys(row).includes("stateLabel"), false, "an unconfirmed restored row renders no state label");
      d.release();
      await retry;
      await waitFor(() => f.chat.state().binding.state === "established", "restore committed");
      const after = f.chat.subagentTree().groups.find((g) => (g.idleRows ?? []).some((r) => r.sessionId === "child-1"));
      assert.ok(after, "committed provenance keeps the child in the inactive partition");
    } finally {
      d.release();
      await f.dispose();
    }
  });

  it("RCVY-03: empty/absent replay payload — the restore attempt completes with no child-tree change", async () => {
    const f = makeTreeFixture(createMockAgent({ initialize: LOAD_CAPS }), "replay-empty");
    try {
      await f.chat.start();
      await f.chat.prompt("root turn");
      await f.chat.reconnect();
      await waitFor(() => f.chat.state().binding.state === "established", "restore done");
      assert.equal(f.chat.childNodes().length, 0, "no children");
      assert.equal(f.chat.subagentTree().groups.length, 0, "no child-tree change from an absent replay");
    } finally {
      await f.dispose();
    }
  });
});

// 23-03 (RCVY-05, RSTR-01 groundwork): per-child staging/rollback parity
// with the root, and the request-only restore context. All cases drive the
// reachable restore path: reconnect → restoreOnReconnect (deferrable or
// throwing load/resume handler) → retryEstablishment → restoreOnReconnect.
describe("per-child staging/rollback + request-only e2e (23-03, RCVY-05)", () => {
  const failLoad = () => {
    const error = new Error("load rejected") as Error & { code?: number };
    error.code = -32000;
    throw error;
  };
  /** Deferred restore handler — pre-response replay by construction. */
  const deferredRestore = (succeed = false) => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    return {
      release,
      loadSession: () => gate.then(() => (succeed ? ({} as never) : failLoad())),
      resumeSession: () => gate.then(() => (succeed ? ({} as never) : failLoad())),
    };
  };

  /** Gen-1 child on a live chat, then a reconnect restore deferred/failing. */
  const restoreFixture = (
    chatId: string,
    overrides: Parameters<typeof createMockAgent>[0],
  ) => {
    const mock = createMockAgent({
      initialize: LOAD_AUTH_CAPS,
      auth: { methods: [{ id: "mock-login", name: "Mock login" }], gated: ["session/load"] },
      ...overrides,
    });
    const f = makeTreeFixture(mock, chatId);
    return f;
  };
  const liveChild = async (f: ReturnType<typeof makeTreeFixture>, sid: string) => {
    f.mock.announceSubagent("s1", sid, { state: { state: "running" } });
    await waitFor(() => f.chat.childNodes().some((n) => n.childSessionId === sid), `child ${sid} announced`);
    return f.chat.childNodes().find((n) => n.childSessionId === sid)!;
  };

  it("rolls back directed stores before retaining new root and child chunks", async () => {
    const d = deferredRestore();
    const f = makeTreeFixture(createMockAgent({ initialize: LOAD_CAPS, ...d }), "directed-rollback");
    const content = (text: string) => ({ type: "text", text });
    const directed = (items: ReturnType<typeof f.chat.snapshot>["items"]) => items.filter((i) => i.type === "sessionMessage");
    try {
      await f.chat.start();
      await f.chat.prompt("start");
      await liveChild(f, "child");
      const reconnecting = f.chat.reconnect();
      await waitFor(() => f.mock.received.load.length === 1, "load pending");
      f.mock.announceSubagent("s1", "child", { state: { state: "running" } });
      await waitFor(() => f.chat.subagentTree().groups.some((g) => [...g.rows, ...(g.idleRows ?? [])].some((r) => r.sessionId === "child")), "child routed");
      for (const sid of ["s1", "child"]) {
        f.mock.emitSessionMessageChunk(sid, "fresh", content("hello"));
        f.mock.emitSessionMessageChunk(sid, "fresh", content(" world"));
      }
      await waitFor(() => directed(f.chat.snapshot().items)[0]?.content === "hello world" && directed(f.chat.childNodes()[0]!.snapshot().items)[0]?.content === "hello world", "chunks delivered");
      d.release();
      await reconnecting;
      assert.equal(directed(f.chat.snapshot().items)[0]?.content, "hello world");
      assert.equal(directed(f.chat.childNodes()[0]!.snapshot().items)[0]?.content, "hello world");
    } finally {
      d.release();
      await f.dispose();
    }
  });

  it("retains reused root and child IDs after a successful replacement removed them", async () => {
    let count = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const f = makeTreeFixture(createMockAgent({
      initialize: LOAD_CAPS,
      loadSession: async () => {
        if (++count === 1) {
          f.mock.announceSubagent("s1", "child", { state: { state: "running" } });
          await waitFor(() => f.chat.subagentTree().groups.some((g) => [...g.rows, ...(g.idleRows ?? [])].some((r) => r.sessionId === "child")), "replacement child");
          return {};
        }
        await gate;
        throw new Error("failed load");
      },
    }), "reused-id");
    const chunk = (value: string) => ({ sessionUpdate: "agent_message_chunk", messageId: "reused", content: { type: "text", text: value } } as SessionUpdate);
    try {
      await f.chat.start();
      await f.chat.prompt("start");
      await liveChild(f, "child");
      f.mock.emitSessionUpdate("s1", chunk("old root"));
      f.mock.sendChildUpdate("child", chunk("old child"));
      await waitFor(() => f.chat.snapshot().items.some((i) => "text" in i && i.text === "old root") && f.chat.childNodes()[0]!.snapshot().items.length === 1, "old content");
      await f.chat.reconnect();
      assert.ok(!f.chat.snapshot().items.some((i) => "text" in i && i.text === "old root"));
      assert.equal(f.chat.childNodes()[0]!.snapshot().items.length, 0);
      const reconnecting = f.chat.reconnect();
      await waitFor(() => count === 2, "second load pending");
      f.mock.announceSubagent("s1", "child", { state: { state: "running" } });
      await waitFor(() => f.chat.subagentTree().groups.some((g) => [...g.rows, ...(g.idleRows ?? [])].some((r) => r.sessionId === "child")), "second child routed");
      f.mock.emitSessionUpdate("s1", chunk("new root"));
      f.mock.sendChildUpdate("child", chunk("new child"));
      await waitFor(() => f.chat.snapshot().items.some((i) => "text" in i && i.text === "new root") && f.chat.childNodes()[0]!.snapshot().items.some((i) => "text" in i && i.text === "new child"), "new content");
      release();
      await reconnecting;
      assert.ok(f.chat.snapshot().items.some((i) => "text" in i && i.text === "new root"));
      assert.ok(f.chat.childNodes()[0]!.snapshot().items.some((i) => "text" in i && i.text === "new child"));
    } finally {
      release();
      await f.dispose();
    }
  });

  for (const mode of ["load", "resume"] as const) {
    it(`retains root and new descendant observations on failed ${mode} without grants`, async () => {
      const d = deferredRestore();
      const f = makeTreeFixture(createMockAgent({ initialize: mode === "load" ? LOAD_CAPS : RESUME_CAPS, ...d }), `rollback-observations-${mode}`);
      try {
        const opening = mode === "load" ? f.chat.loadExisting("s1") : f.chat.resumeExisting("s1");
        await waitFor(() => mode === "load" ? f.mock.received.load.length > 0 : f.mock.received.resume.length > 0, "restore pending");
        f.mock.emitSessionUpdate("s1", text("root-window"));
        f.mock.announceSubagent("s1", "parent", { state: { state: "running" }, capabilities: { cancel: {} } });
        f.mock.announceSubagent("parent", "leaf", { state: { state: "running" }, capabilities: { cancel: {} } });
        f.mock.sendChildUpdate("leaf", text("leaf-window"));
        await waitFor(() => f.chat.childNodes().some((n) => n.childSessionId === "leaf" && n.snapshot().items.length > 0), "window observations delivered");
        d.release();
        await assert.rejects(opening);
        assert.ok(f.chat.snapshot().items.some((item) => "text" in item && item.text === "root-window"));
        const leaf = f.chat.childNodes().find((n) => n.childSessionId === "leaf")!;
        assert.ok(leaf.snapshot().items.some((item) => "text" in item && item.text === "leaf-window"));
        assert.ok(f.chat.childNodes().some((n) => n.childSessionId === "parent"));
        assert.equal(leaf.snapshot().historical, true);
        assert.equal(f.chat.cancelChildWork(leaf.childId).kind, "refused");
      } finally {
        d.release();
        await f.dispose();
      }
    });
  }

  it("preserves existing identified and ID-less resume continuations on failure", async () => {
    const d = deferredRestore();
    const f = makeTreeFixture(createMockAgent({ initialize: RESUME_CAPS, ...d }), "resume-continuation");
    const chunk = (value: string) => ({ sessionUpdate: "agent_message_chunk", messageId: "same", content: { type: "text", text: value } } as SessionUpdate);
    try {
      await f.chat.start();
      await f.chat.prompt("start");
      f.mock.emitSessionUpdate("s1", chunk("before"));
      f.mock.announceSubagent("s1", "child", { state: { state: "running" } });
      await waitFor(() => f.chat.childNodes().length === 1, "child announced");
      f.mock.sendChildUpdate("child", chunk("before"));
      await waitFor(() => f.chat.childNodes()[0]!.snapshot().items.length === 1 && f.chat.snapshot().items.some((i) => "text" in i && i.text === "before"), "initial chunks");
      const reconnecting = f.chat.reconnect();
      await waitFor(() => f.mock.received.resume.length === 1, "resume pending");
      f.mock.announceSubagent("s1", "child", { state: { state: "running" } });
      f.mock.emitSessionUpdate("s1", chunk("-after"));
      f.mock.sendChildUpdate("child", chunk("-after"));
      f.mock.emitSessionUpdate("s1", { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "idless" } });
      await waitFor(() => f.chat.snapshot().items.some((i) => "text" in i && i.text.includes("idless")), "resume frames delivered");
      d.release();
      await reconnecting;
      assert.ok(f.chat.snapshot().items.filter((i) => "text" in i).map((i) => i.text).join("").includes("before-after"));
      assert.ok(f.chat.snapshot().items.some((i) => "text" in i && i.text.includes("idless")));
      assert.ok(f.chat.childNodes()[0]!.snapshot().items.filter((i) => "text" in i).map((i) => i.text).join("").includes("before-after"));
    } finally {
      d.release();
      await f.dispose();
    }
  });

  it("RCVY-05: owned-failed load rolls the child's staged items and the tree back to the pre-RPC state", async () => {
    const d = deferredRestore();
    const f = restoreFixture("perchild-rollback", { ...d });
    try {
      await f.chat.start();
      await f.chat.prompt("root turn");
      const child = await liveChild(f, "child-1");
      f.mock.sendChildUpdate("child-1", text("child works"));
      await waitFor(() => child.snapshot().items.length === 1, "gen-1 child streamed one item");
      // A failed restore with a REPLAY inside the window: gen-2's restore is
      // auth-gated (retryable), deferred, then throws — the replayed frames
      // staged with the attempt must roll back wholesale.
      await f.chat.reconnect();
      await waitFor(() => f.chat.state().binding.state === "auth-required", "restore gated");
      await f.chat.authenticate("mock-login");
      const retry = f.chat.retryEstablishment();
      await waitFor(() => f.mock.received.load.length === 2, "retry load in flight");
      f.mock.announceSubagent("s1", "child-1", { state: { state: "running" }, title: "replayed" });
      await waitFor(() => [...f.chat.subagentTree().groups].some((g) => [...g.rows, ...(g.idleRows ?? [])].some((r) => r.sessionId === "child-1")), "replay reached the tree");
      // True replay semantics: the SAME historical chunk (identical messageId)
      // re-sent — this is what the rollback must never re-append.
      f.mock.sendChildUpdate("child-1", text("child works"));
      d.release();
      await retry;
      await waitFor(() => f.chat.state().binding.state === "failed-open", "restore failed");
      // The replayed item rolled back — only the gen-1 recorded outcome stays.
      const node = f.chat.childNodes().find((n) => n.childSessionId === "child-1")!;
      const texts = node.snapshot().items.filter((i) => "text" in i).map((i) => (i as { text: string }).text);
      assert.equal(texts.filter((t) => t === "child works").length, 1, "the replayed historical chunk never re-appends onto retained content");
      assert.equal(node.snapshot().items.length, 1, "staged region rolled back to the pre-RPC state");
      assert.equal(node.displayTitle(), "Subagent 1", "the replayed association title rolled back with the tree");
      // 261107-bpt: the rolled-back candidate is retained as restore
      // provenance — it stays visible in the inactive partition, grantless.
      const rolledGroup = f.chat.subagentTree().groups.find((g) => g.parentSessionId === "s1");
      const rolledRows = rolledGroup === undefined
        ? []
        : [...rolledGroup.rows, ...(rolledGroup.idleRows ?? [])].filter((r) => r.childId === node.childId);
      assert.equal(rolledRows.length, 1, "the rolled-back candidate stays visible — exactly one row form");
      assert.equal(rolledRows[0]!.historical, true, "the rolled-back row renders historical");
      assert.equal(rolledGroup!.idleGroup?.childIds.includes(node.childId), true, "the rolled-back child lives in the inactive partition");
      assert.equal(rolledRows[0]!.cancelPermitted, false, "no cancel grant on the rolled-back row");
      assert.equal(node.snapshot().historical, true, "rolled-back node stays historical");
      assert.equal(f.chat.cancelChildWork(node.childId).kind, "refused", "no grant after rollback");
    } finally {
      await f.dispose();
    }
  });

  it("RCVY-05: successful load REPLACES — replaying the same frames after success never duplicates", async () => {
    const d = deferredRestore(true);
    const f = restoreFixture("perchild-replace", { ...d });
    try {
      await f.chat.start();
      await f.chat.prompt("root turn");
      const child = await liveChild(f, "child-1");
      f.mock.sendChildUpdate("child-1", text("retained works"));
      await waitFor(() => child.snapshot().items.length === 1, "one gen-1 item");
      await f.chat.reconnect();
      await waitFor(() => f.chat.state().binding.state === "auth-required", "restore gated");
      await f.chat.authenticate("mock-login");
      const retry = f.chat.retryEstablishment();
      await waitFor(() => f.mock.received.load.length === 2, "retry load in flight");
      // A duplicate replay inside the window (the announcement twice, the
      // historical chunk once): the load-mode staged region is REBUILT by
      // the replay — the same historical chunk never appends onto the
      // retained rows (without staging it would merge/append onto them).
      // (Announcement first — a real replay re-announces the child, then
      // replays its history; the chunk below lands on the replaced region.)
      f.mock.announceSubagent("s1", "child-1", { state: { state: "running" } });
      await waitFor(() => f.chat.subagentTree().groups.some((g) => [...g.rows, ...(g.idleRows ?? [])].some((r) => r.sessionId === "child-1")), "replay announcement staged");
      f.mock.announceSubagent("s1", "child-1", { state: { state: "running" } });
      f.mock.sendChildUpdate("child-1", text("retained works"));
      d.release();
      await retry;
      await waitFor(() => f.chat.state().binding.state === "established", "restore committed");
      const node = f.chat.childNodes().find((n) => n.childSessionId === "child-1")!;
      const texts = node.snapshot().items.filter((i) => "text" in i).map((i) => (i as { text: string }).text);
      assert.equal(texts.filter((t) => t === "retained works").length, 1, "no duplicate append onto retained identity");
      assert.equal(texts.filter((t) => t === "retained worksretained works").length, 0, "the replayed chunk never merges onto the retained item");
      assert.equal(f.chat.childNodes().filter((n) => n.childSessionId === "child-1").length, 1, "exactly one node");
    } finally {
      await f.dispose();
    }
  });

  it("RCVY-05: interleaved live child content mid-restore is retained exactly once after rollback", async () => {
    const d = deferredRestore();
    const f = restoreFixture("perchild-interleave", { ...d });
    try {
      await f.chat.start();
      await f.chat.prompt("root turn");
      const child = await liveChild(f, "child-1");
      f.mock.sendChildUpdate("child-1", text("retained works"));
      await waitFor(() => child.snapshot().items.length === 1, "one gen-1 item");
      await f.chat.reconnect();
      await waitFor(() => f.chat.state().binding.state === "auth-required", "restore gated");
      await f.chat.authenticate("mock-login");
      const retry = f.chat.retryEstablishment();
      await waitFor(() => f.mock.received.load.length === 2, "retry in flight");
      // Interleaved LIVE content on the still-usable transport, mid-RPC —
      // the candidate announcement restores routing first, then a FRESH
      // messageId chunk (live, not replayed history) lands in the window.
      f.mock.announceSubagent("s1", "child-1", { state: { state: "running" } });
      await waitFor(() => f.chat.subagentTree().groups.some((g) => [...g.rows, ...(g.idleRows ?? [])].some((r) => r.sessionId === "child-1")), "candidate staged");
      f.mock.sendChildUpdate("child-1", text("live mid-restore"));
      await waitFor(
        () => f.chat.childNodes().find((n) => n.childSessionId === "child-1")!.snapshot().items.length === 1,
        "live frame landed once in the staged region",
      );
      d.release();
      await retry;
      await waitFor(() => f.chat.state().binding.state === "failed-open", "restore failed");
      const node = f.chat.childNodes().find((n) => n.childSessionId === "child-1")!;
      const texts = node.snapshot().items.filter((i) => "text" in i).map((i) => (i as { text: string }).text);
      assert.equal(texts.filter((t) => t === "live mid-restore").length, 1, "interleaved live content retained exactly once");
      assert.equal(texts.filter((t) => t === "retained works").length, 1, "retained content never double-appended");
    } finally {
      await f.dispose();
    }
  });

  it("RCVY-05: rollback re-registers no settled request as actionable", async () => {
    const d = deferredRestore();
    const f = restoreFixture("perchild-settled", { ...d });
    try {
      await f.chat.start();
      await f.chat.prompt("root turn");
      const child = await liveChild(f, "child-1");
      // A live request that the user ANSWERS (settles) on gen 1.
      const permissionP = f.mock.requestPermission(permission);
      await waitFor(() => f.chat.pendingInteractions().length === 1, "card pending");
      const card = f.chat.pendingInteractions()[0]!;
      assert.equal(f.chat.resolveInteraction(card.interactionId, { outcome: { outcome: "selected", optionId: "allow" } }), true);
      assert.deepEqual(await permissionP, { outcome: { outcome: "selected", optionId: "allow" } });
      await f.chat.reconnect();
      await waitFor(() => f.chat.state().binding.state === "auth-required", "gated");
      await f.chat.authenticate("mock-login");
      const retry = f.chat.retryEstablishment();
      await waitFor(() => f.mock.received.load.length === 2, "retry in flight");
      // The replay re-announces the child inside the window (retained
      // candidate) so the live request below scopes to it.
      f.mock.announceSubagent("s1", "child-1", { state: { state: "running" } });
      await waitFor(() => f.chat.subagentTree().groups.some((g) => [...g.rows, ...(g.idleRows ?? [])].some((r) => r.sessionId === "child-1")), "candidate staged");
      // A NEW live permission for the same child, arriving pre-response on
      // the still-usable transport (the settled gen-1 request can never be
      // re-registered — its audit record is generation-owned and the gen-2
      // tracker starts empty; a coincident id would be a NEW live request).
      const replayP = f.mock.requestPermission(permission);
      await waitFor(() => f.chat.pendingInteractions().length === 1, "replayed card staged");
      d.release();
      await retry;
      await waitFor(() => f.chat.state().binding.state === "failed-open", "failed");
      // Rollback resurrects no settled request and discards no reachable
      // live one: exactly one pending card (the live window request), and
      // the settled gen-1 record is untouched (its generation answered it).
      assert.equal(f.chat.pendingInteractions().length, 1, "the live window request stays reachable after rollback");
      assert.equal(f.chat.pendingInteractions()[0]!.kind, "permission", "exactly the live permission card — no settled request re-registered");
      assert.equal(f.chat.answeredPermissions().length, 0, "the gen-1 settled record stays settled — nothing re-registered from replay");
      // Retirement settles it exactly once, cancelled.
      await f.chat.close();
      assert.deepEqual(await replayP, { outcome: { outcome: "cancelled" } });
      assert.equal(f.chat.pendingInteractions().length, 0, "no actionable card remains");
    } finally {
      await f.dispose();
    }
  });

  it("RCVY-05 (request-only): a live request for a child announced during a FAILED restore is retained, unconfirmed, grantless — and settles exactly once at retirement", async () => {
    const d = deferredRestore();
    const f = restoreFixture("perchild-requestonly", { ...d });
    try {
      await f.chat.start();
      await f.chat.prompt("root turn");
      await f.chat.reconnect();
      await waitFor(() => f.chat.state().binding.state === "auth-required", "gated");
      await f.chat.authenticate("mock-login");
      const retry = f.chat.retryEstablishment();
      await waitFor(() => f.mock.received.load.length === 2, "retry in flight");
      // The child is FIRST announced during the failing restore, then a LIVE
      // request arrives for it on the still-usable transport.
      f.mock.announceSubagent("s1", "child-1", { state: { state: "running" } });
      await waitFor(() => f.chat.childNodes().some((n) => n.childSessionId === "child-1"), "child announced mid-restore");
      const permissionP = f.mock.requestPermission(permission);
      await waitFor(() => f.chat.pendingInteractions().length === 1, "request-only card live");
      const node = f.chat.childNodes().find((n) => n.childSessionId === "child-1")!;
      d.release();
      await retry;
      await waitFor(() => f.chat.state().binding.state === "failed-open", "restore failed");
      await waitFor(() => node.requestOnly() !== undefined, "restore failure pins the request-only context");
      // Rollback does NOT delete the context: card + chain retained,
      // unconfirmed activity, no grants.
      assert.equal(f.chat.pendingInteractions().length, 1, "request-only card SURVIVES rollback");
      assert.ok(node.requestOnly() !== undefined, "node pins the request-only context");
      assert.equal(f.chat.cancelChildWork(node.childId).kind, "refused", "no mutation grant (capabilities undefined)");
      const row = f.chat.subagentTree().groups.flatMap((g) => [...g.rows, ...(g.idleRows ?? [])]).find((r) => r.sessionId === "child-1");
      assert.ok(row, "the request owner remains navigable without mutation grants");
      assert.equal(row.cancelPermitted, false);
      // Retirement settles it EXACTLY once.
      await f.chat.close();
      assert.deepEqual(await permissionP, { outcome: { outcome: "cancelled" } });
      assert.equal(f.chat.pendingInteractions().length, 0, "no actionable controls remain");
      assert.equal(node.requestOnly(), undefined, "retirement cleared the context");
      assert.equal(f.mock.received.cancel.length, 0, "root session/cancel never touched for the child");
    } finally {
      await f.dispose();
    }
  });

  it("RCVY-05 (request-only reconcile): a later successful restore reconciles ONLY by generation + retained-chain equality — never childId coincidence", async () => {
    // Gen 2's restore FAILS while a request-only context is pinned for the
    // child announced during it; gen 3's restore SUCCEEDS.
    let attempt = 0;
    const d = deferredRestore();
    const mock = createMockAgent({
      initialize: LOAD_AUTH_CAPS,
      auth: { methods: [{ id: "mock-login", name: "Mock login" }], gated: ["session/load"] },
      loadSession: () => { attempt += 1; return attempt === 1 ? d.loadSession() : {}; },
    });
    const f = makeTreeFixture(mock, "perchild-reconcile");
    try {
      await f.chat.start();
      await f.chat.prompt("root turn");
      await f.chat.reconnect();
      await waitFor(() => f.chat.state().binding.state === "auth-required", "gated");
      await f.chat.authenticate("mock-login");
      const retry = f.chat.retryEstablishment();
      await waitFor(() => f.mock.received.load.length === 2, "failing restore in flight");
      // Child first announced during the FAILED restore + a live request.
      f.mock.announceSubagent("s1", "child-1", { state: { state: "running" } });
      await waitFor(() => f.chat.childNodes().some((n) => n.childSessionId === "child-1"), "announced");
      const permissionP = f.mock.requestPermission(permission);
      await waitFor(() => f.chat.pendingInteractions().length === 1, "request-only card");
      const pinned = f.chat.childNodes().find((n) => n.childSessionId === "child-1")!;
      d.release();
      await retry;
      await waitFor(() => f.chat.state().binding.state === "failed-open", "failed restore");
      await waitFor(() => pinned.requestOnly() !== undefined, "restore failure pins the context");
      // The restoring generation REPLAYS the same child — a coincident
      // childId under a DIFFERENT generation must NEVER reconcile the context.
      f.mock.announceSubagent("s1", "child-1", { state: { state: "running" } });
      await waitFor(() => f.chat.state().binding.state === "failed-open", "still failed");
      assert.ok(pinned.requestOnly() !== undefined, "no reconciliation outside an owned successful restore");
      // A LATER successful restore (retryEstablishment, load succeeds now).
      const later = f.chat.retryEstablishment();
      await later;
      await waitFor(() => f.chat.state().binding.state === "established", "later restore succeeded");
      // The successful restore announced the same chain → the pinned context
      // reconciled (cleared) and the child re-established by chain identity.
      const nodes = f.chat.childNodes().filter((n) => n.childSessionId === "child-1");
      assert.equal(nodes.length, 1, "one node — chain identity, no duplicate");
      assert.equal(pinned.requestOnly(), undefined, "owned success reconciles the pinned context by generation + chain");
      // The card is still reachable through the normal settle path.
      await f.chat.close();
      assert.deepEqual(await permissionP, { outcome: { outcome: "cancelled" } });
    } finally {
      await f.dispose();
    }
  });

  it("RCVY-06/A2: a stored idle outcome survives the sweep — the idle group still contains the historical-labeled branch after connection loss", async () => {
    const mock = createMockAgent({
      initialize: LOAD_AUTH_CAPS,
      auth: { methods: [{ id: "mock-login", name: "Mock login" }], gated: ["session/load"] },
    });
    const f = makeTreeFixture(mock, "idle-survival");
    try {
      await f.chat.start();
      await f.chat.prompt("root turn");
      // Announce → the child reports a confirmed idle finish.
      f.mock.announceSubagent("s1", "child-1", { title: "Finisher", state: { state: "idle", stopReason: "end_turn" } });
      await waitFor(
        () => {
          const g = f.chat.subagentTree().groups.find((gr) => gr.parentSessionId === "s1");
          return g?.idleGroup?.childIds.includes("c1") === true;
        },
        "the branch groups on its confirmed idle outcome",
      );
      const before = f.chat.subagentTree().groups.find((g) => g.parentSessionId === "s1")!;
      assert.equal(before.idleGroup?.count, 1);
      assert.equal(before.rows.find((r) => r.childId === "c1"), undefined, "grouped out of the main partition");
      assert.equal(before.idleRows?.find((r) => r.childId === "c1")?.historical, undefined, "live row carries no historical flag");

      // Connection loss → the sweep retires the generation: every node goes
      // historical; the retained workState must still satisfy grouping.
      await f.chat.reconnect();
      await waitFor(() => f.chat.state().binding.state === "auth-required", "restore gated (sweep already fired)");
      const after = f.chat.subagentTree().groups.find((g) => g.parentSessionId === "s1");
      assert.ok(after, "the parent group survives invalidation");
      assert.deepEqual(after!.idleGroup?.childIds, ["c1"], "the stored idle outcome still satisfies grouping evidence (group never dissolves)");
      assert.equal(after!.idleGroup?.count, 1);
      const grouped = after!.idleRows?.find((r) => r.childId === "c1");
      assert.ok(grouped, "the branch appears exactly once, in the idle partition");
      assert.equal(grouped!.historical, true, "the grouped row is labeled historical");
      assert.equal(after!.rows.find((r) => r.childId === "c1"), undefined, "still exactly one row form (never a copy)");
    } finally {
      await f.dispose();
    }
  });
});
