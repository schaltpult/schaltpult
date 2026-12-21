// 23-06 (ACCT-01/02): wave-0 accounting suite — per-session usage/cost display
// discipline and the proof-by-test negative matrix that child identity grants
// nothing new. Style: childNode table rows + the restrictedActions negative
// matrix precedent. RED at HEAD for the cost-line display-state cases (the
// footer currently conflates never-reported with reported-without-cost);
// everything else pins already-landed behavior.

import assert from "node:assert/strict";
import type { SessionUpdate } from "@agentclientprotocol/sdk/unstable";
import { createTimelineReducer } from "../../src/timeline/reducer.js";
import type { TimelineItem } from "../../src/timeline/types.js";
import { createChildNode } from "../../src/subagents/childNode.js";
import { validatePanelIntent, type PanelHostState } from "../../src/wire/intentValidator.js";
import { CHILD_PERMITTED_OPERATIONS } from "../../src/subagents/restrictedActions.js";
import { projectSubagentTree, type ChildRowJoin } from "../../src/agentOverview/treeProjection.js";
import { renderer } from "../support/fakeDom.js";
import {
  loadHostPanel,
  startChat,
  waitFor as waitForHost,
  flushTwice,
} from "../support/panelHostHarness.js";
import { makeTreeFixture, waitFor } from "../support/sessionTreeHarness.js";
import { noopLog } from "../../src/util/log.js";

const log = noopLog;

const child = (childId: string, childSessionId: string, lifetime = 1) =>
  createChildNode({ rootChatId: "chat-1", childId, childSessionId, lifetime, ports: { log } });

const usageWith = (used: number, cost?: { amount: number; currency: string }): SessionUpdate =>
  ({
    sessionUpdate: "usage_update",
    used,
    size: 200,
    ...(cost !== undefined ? { cost } : {}),
  }) as SessionUpdate;

// --- Display states (ACCT-01): the cost line discipline ---------------------

describe("subagents/accounting cost display states (23-06, ACCT-01)", () => {
  // The 4-row display table: never-reported / reported-without-cost /
  // reported-with-cost / historical — missing is NEVER 0.00, never-reported
  // is NEVER an "unknown" label, and reported-without-cost is NEVER a number.
  type Row = {
    name: string;
    reports: SessionUpdate[];
    /** Payload expectation: absent = the costLine field must NOT be posted. */
    costLine: string | undefined;
    historical: boolean;
  };
  const rows: Row[] = [
    { name: "never reported → the cost line is omitted entirely (no field posted)", reports: [], costLine: undefined, historical: false },
    { name: "reported without cost → an explicit host-built unknown label, never a numeric", reports: [usageWith(42)], costLine: "Cost: unknown", historical: false },
    { name: "reported with cost → the precomputed costString value", reports: [usageWith(42, { amount: 0.3, currency: "USD" })], costLine: "Cost: $0.3", historical: false },
    { name: "historical reported usage keeps the existing historical title suffix", reports: [usageWith(42, { amount: 0.3, currency: "USD" })], costLine: "Cost: $0.3", historical: true },
  ];

  for (const row of rows) {
    it(`childNode table: ${row.name}`, () => {
      const node = child("c1", "child-s1");
      for (const r of row.reports) node.apply(r);
      if (row.historical) node.markHistorical();
      const record = node.usageRecord();
      if (row.reports.length === 0) {
        assert.deepEqual(record, { reported: false }, "missing stays the {reported:false} sentinel, never zero");
      } else {
        assert.ok(record.reported === true, "reported");
        assert.equal(record.historical, row.historical);
      }
    });

    it(`renderer table: ${row.name}`, () => {
      const r = renderer(false);
      const reported = row.reports.length > 0;
      const last = row.reports.at(-1);
      const usage = reported && last !== undefined
        ? (last as { used: number; size: number; cost?: { amount: number; currency: string } })
        : null;
      r.receive({
        t: "view", view: "show-child", chatId: "root-1", childId: "c1", cwd: "/ws",
        designation: "Subagent · Researcher",
        breadcrumb: [{ label: "Root", chatId: "root-1" }],
        pinnedNotice: "Assigned.",
        cancelPermitted: false, cancelPending: false, historical: row.historical,
        usage,
        usageHistorical: row.historical && reported,
        dirs: {},
        draft: null,
        ...(row.costLine !== undefined ? { costLine: row.costLine } : {}),
      });
      const cost = r.root.querySelector("[data-role=\"child-cost\"]");
      if (row.costLine === undefined) {
        assert.equal(cost, undefined, "no cost element when the cost line is omitted");
      } else {
        assert.ok(cost, "the cost line element renders");
        assert.equal(cost!.textContent, row.costLine, "the renderer carries the host-built string verbatim (textContent only)");
        assert.ok(!/\$?0\.00/.test(cost!.textContent ?? ""), "never a synthesized 0.00");
      }
      // The historical suffix stays on the usage line's title (23-05 seam).
      const usageLine = r.root.querySelector("[data-role=\"child-usage\"]");
      assert.ok(usageLine);
      if (row.historical && usage !== null) {
        assert.match(usageLine!.title ?? "", /\(historical\)$/);
      }
    });
  }

  it("host payload: activation carries the view cost line; live cost arrives through child-facts (omit / unknown / costString)", async () => {
    const h = loadHostPanel();
    const chatId = await startChat(h);
    const tools = h.toolsFor(chatId);
    await h.receive({ command: "chat/send", chatId, text: "hi" });
    await waitForHost(() => tools.mock.received.prompt.length === 1);
    tools.mock.announceSubagent("s1", "child-1", { title: "Researcher" });
    const childId = await waitForHost(() => h.panel.overview.childIdsByChat()[chatId]?.[0]);
    h.panel.overview.activateChild(chatId, childId);
    await flushTwice();
    const lastChildView = () =>
      [...h.posts].reverse().find((p) => p.t === "view" && p.view === "show-child") as Record<string, unknown>;
    const lastChildFacts = () =>
      [...h.posts].reverse().find((p) => p.t === "child-facts") as Record<string, unknown> | undefined;
    const factsCount = () => h.posts.filter((p) => p.t === "child-facts").length;

    // (1) never reported → the activation view omits the costLine field.
    assert.equal("costLine" in lastChildView(), false, "no costLine field before any report");

    // (2) reported without cost → the host-built unknown label on a live
    // child-facts patch (31-02: live cost is a strip fact, not a re-shell).
    tools.mock.sendChildUpdate("child-1", usageWith(7, undefined));
    await waitForHost(() => {
      const f = lastChildFacts();
      return f?.costLine === "Cost: unknown" ? f : undefined;
    });

    // (3) reported with cost → the precomputed costString value; repeated
    // cumulative reports replace (idempotent), never accumulate.
    tools.mock.sendChildUpdate("child-1", usageWith(9, { amount: 0.3, currency: "USD" }));
    await waitForHost(() => {
      const f = lastChildFacts();
      return f?.costLine === "Cost: $0.3" ? f : undefined;
    });
    const f3 = lastChildFacts()!;
    assert.deepEqual(f3.usage, { used: 9, size: 200, cost: { amount: 0.3, currency: "USD" } });
    const beforeRepeat = factsCount();
    tools.mock.sendChildUpdate("child-1", usageWith(9, { amount: 0.3, currency: "USD" }));
    await new Promise((r) => setTimeout(r, 40));
    await flushTwice();
    assert.equal(factsCount(), beforeRepeat, "the identical cumulative report posts no second patch");
    const f4 = lastChildFacts()!;
    assert.deepEqual(f4.usage, { used: 9, size: 200, cost: { amount: 0.3, currency: "USD" } }, "the same cumulative report twice yields the single latest value");
    assert.equal(f4.costLine, "Cost: $0.3");
    // No 0.00 synthesis anywhere in the payload.
    assert.ok(!JSON.stringify(h.posts).includes("0.00"), "no synthesized 0.00 in any posted payload");
  });
});

// --- Idempotency (ACCT-01): replace, never accumulate ------------------------

describe("subagents/accounting idempotent cumulative usage reports (23-06, ACCT-01)", () => {
  it("the same cumulative report applied twice yields the single latest value (replace, not add)", () => {
    const node = child("c1", "child-s1");
    node.apply(usageWith(42, { amount: 0.3, currency: "USD" }));
    node.apply(usageWith(42, { amount: 0.3, currency: "USD" }));
    assert.deepEqual(
      node.usageRecord(),
      { reported: true, usage: { used: 42, size: 200, cost: { amount: 0.3, currency: "USD" } }, historical: false },
    );
  });

  it("a second cumulative report with a larger total replaces, never double-adds", () => {
    const node = child("c1", "child-s1");
    node.apply(usageWith(42, { amount: 0.3, currency: "USD" }));
    node.apply(usageWith(50, { amount: 0.5, currency: "USD" }));
    assert.deepEqual(
      node.usageRecord(),
      { reported: true, usage: { used: 50, size: 200, cost: { amount: 0.5, currency: "USD" } }, historical: false },
      "the latest value replaces — 92/0.8 (a sum) would be the failure",
    );
  });
});

// --- Parent card own-cost only (ACCT-01): never a sum, never a rollup --------

describe("subagents/accounting parent card shows the parent's own cost only (23-06, ACCT-01)", () => {
  it("a child's reported cost never leaks into the root view's usage or the overview card", async () => {
    const h = loadHostPanel();
    const chatId = await startChat(h);
    const tools = h.toolsFor(chatId);
    await h.receive({ command: "chat/send", chatId, text: "hi" });
    await waitForHost(() => tools.mock.received.prompt.length === 1);
    tools.mock.announceSubagent("s1", "child-1", { title: "Researcher" });
    const childId = await waitForHost(() => h.panel.overview.childIdsByChat()[chatId]?.[0]);
    tools.mock.sendChildUpdate("child-1", usageWith(9, { amount: 0.3, currency: "USD" }));
    await flushTwice();
    h.panel.activateChat(chatId, "overview");
    await flushTwice();
    const rootView = [...h.posts].reverse().find((p) => p.t === "view" && p.view === "show-chat") as Record<string, unknown>;
    assert.ok(rootView, "the root view posted");
    const rootUsage = rootView.usage as { cost?: unknown } | null | undefined;
    assert.ok(
      rootUsage === null || rootUsage === undefined || (rootUsage as { cost?: unknown }).cost === undefined,
      "the root's own usage record only — never the child's cost, never a sum",
    );
    assert.ok(!JSON.stringify(rootView).includes("0.3"), "the child's cost never appears on the root view");
  });
});

// --- ACCT-01 structural negative: no aggregated cost in the projection -------

describe("subagents/accounting negative: no aggregation path in the projection (23-06, ACCT-01)", () => {
  it("projectSubagentTree output carries no cost-rollup field (structural)", () => {
    const joins: ChildRowJoin[] = [
      {
        childId: "c1", sessionId: "s-child", parentSessionId: "s-root", announcementOrder: 1,
        title: "Researcher", state: { label: "Running", error: false, tag: "running" },
        depth: 1, ancestorTitles: [], unread: false, needsInput: false, cancelPermitted: true,
      },
    ];
    const view = projectSubagentTree("root-1", joins);
    const serialized = JSON.stringify(view);
    assert.ok(!/"cost/.test(serialized), `the tree projection has no cost field: ${serialized}`);
    for (const row of view.groups.flatMap((g) => [...g.rows, ...(g.idleRows ?? [])])) {
      assert.deepEqual(
        Object.keys(row).filter((k) => k.toLowerCase().includes("cost")),
        [],
        "no row key names a cost aggregate",
      );
    }
  });
});

// --- ACCT-02 proof-by-test: policy coverage over child content --------------

describe("subagents/accounting ACCT-02 negative matrix (23-06)", () => {
  const state = (over: Partial<PanelHostState> = {}): PanelHostState => ({
    view: "show-chat",
    chatId: "root-1",
    live: true,
    crashed: false,
    openChatIds: ["root-1"],
    pendingCloseChatId: undefined,
    pendingForm: undefined,
    pendingRemoveAgent: undefined,
    authFlow: undefined,
    pendingInteractions: [],
    childIdsByChat: { "root-1": ["c1"] },
    ...over,
  });

  it("(a) child-scoped intents naming fs/terminal operations fail at the restricted-actions allowlist", () => {
    // Not in CHILD_PERMITTED_OPERATIONS → rejected before any aggregate sees it.
    const fsOrTerminal: Array<[string, Record<string, unknown>]> = [
      ["tool/open-location", { chatId: "root-1", interactionId: "pi-1", index: 0 }],
      ["tool/open-location", { chatId: "root-1", toolCallId: "tc-1", locationIndex: 0 }],
      ["tool/review-diff", { chatId: "root-1", toolCallId: "tc-1", diffIndex: 0 }],
      ["tool/copy-raw", { chatId: "root-1", toolCallId: "tc-1", field: "input" }],
      ["chat/attach", { chatId: "root-1" }],
      ["chat/attach-client-file", { chatId: "root-1" }],
      ["chat/attach-paste-image", { chatId: "root-1" }],
      ["chat/send", { chatId: "root-1", text: "forge" }],
    ];
    for (const [command, payload] of fsOrTerminal) {
      assert.equal(CHILD_PERMITTED_OPERATIONS.has(command), false, `${command} is not child-permitted`);
      const verdict = validatePanelIntent({ command, childId: "c1", ...payload }, state());
      assert.equal(verdict.accepted, false, `${command} child-targeted is rejected`);
      assert.match(verdict.reason, /restricted/);
    }
  });

  it("(a-neg) child identity or reported directories grant no new fs/terminal capability — the allowlist is unchanged and exhaustive", () => {
    // The single source of truth stays exactly cancel + request responses + select.
    assert.deepEqual([...CHILD_PERMITTED_OPERATIONS].sort(), [
      "chat/elicitation-answer",
      "chat/permission-answer",
      "child/cancel-work",
      "child/select",
    ]);
    // A child's agent-reported directories are display-only context: no
    // directory-naming intent exists for a child target at all.
    const verdict = validatePanelIntent(
      { command: "chat/draft", chatId: "root-1", text: "/etc", childId: "c1" },
      state(),
    );
    assert.equal(verdict.accepted, false, "no child-targeted mutation path exists, directories included");
  });

  it("(b) child content passes through the IDENTICAL validateImageBlock/markdown path as root content — shared call, not a parallel one", () => {
    const PNG_1X1_B64 =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    const shared: SessionUpdate[] = [
      { sessionUpdate: "agent_message_chunk", messageId: "m1", content: { type: "text", text: "hello **markdown** <script>alert(1)</script>" } },
      { sessionUpdate: "agent_message_chunk", messageId: "m2", content: { type: "image", data: PNG_1X1_B64, mimeType: "image/png" } },
      { sessionUpdate: "agent_message_chunk", messageId: "m3", content: { type: "image", data: "not-base64!!", mimeType: "image/png" } },
      { sessionUpdate: "agent_message_chunk", messageId: "m4", content: { type: "text", text: "<svg onload=alert(1)>" } },
    ];
    const root = createTimelineReducer("root-1", { log });
    for (const u of shared) root.apply(u);
    const node = child("c1", "child-s1");
    for (const u of shared) node.apply(u);
    // Parity by construction IS the proof: the child rides the same
    // reducer (same validateImageBlock call, same markdown renderer) —
    // identical items shape-for-shape, rejects included.
    // 25-01 (FIX-04): each reducer stamps accept-time identity from its own
    // clock read; parity is over content/shape, not the wall-clock value.
    const withoutStamp = (items: readonly TimelineItem[]) =>
      items.map(({ createdAt: _createdAt, createdAtLabel: _createdAtLabel, ...rest }) => ({ ...rest }));
    assert.deepEqual(
      withoutStamp(node.snapshot().items),
      withoutStamp(root.snapshot()),
      "child content items are identical to root items from the same shared path",
    );
    const items = node.snapshot().items as unknown as Record<string, unknown>[];
    assert.equal(items[1]!.type, "image", "the image block accepted through the shared ingress");
    assert.ok(String(items[1]!.src).startsWith("data:image/png;base64,"), "host-built data: URI from the sniffed mime");
    assert.match(String(items[2]!.label), /^Image not shown/, "the invalid image rejects through the shared ingress (visible label, never silent)");
  });

  it("(c) trust/process cleanup apply unchanged: child nodes never add processes or new connections", async () => {
    const f = makeTreeFixture();
    try {
      await f.chat.start();
      await f.chat.prompt("root turn");
      f.mock.announceSubagent("s1", "child-1", { title: "Researcher" });
      await waitFor(() => f.chat.childNodes().length === 1, "child announced");
      f.mock.sendChildUpdate("child-1", usageWith(9, { amount: 0.3, currency: "USD" }) as never);
      await waitFor(() => {
        const r = f.chat.childNodes()[0]!.usageRecord();
        return r.reported === true;
      }, "child usage recorded");
      assert.equal(f.spawnCount(), 1, "only the root spawn ever happened — a child adds zero processes");
      // Connection-wide trust/recovery intents stay root-keyed: a child
      // reference on them dies at the same shared entry point.
      await f.dispose();
    } finally {
      await f.dispose();
    }
  });

  it("(structural) ACCT-02 added zero new policy machinery — no child-specific policy module exists", async () => {
    const { readdirSync } = await import("node:fs");
    const { join } = await import("node:path");
    const files = readdirSync(join(process.cwd(), "src", "subagents")).filter((f) => f.endsWith(".ts"));
    assert.ok(
      files.every((f) => !/childpolic|child-security|childsanitiz/i.test(f)),
      `no child-specific policy module was introduced: ${files.join(", ")}`,
    );
    // The seam stays the shared one: restrictedActions exports exactly the
    // allowlist + target recognition (no new function since 20-02).
    const mod = await import("../../src/subagents/restrictedActions.js");
    assert.deepEqual(
      Object.keys(mod).sort(),
      ["CHILD_PERMITTED_OPERATIONS", "MAX_CHILD_ID_LENGTH", "childTargetOf", "isChildPermittedOperation"],
    );
  });
});
