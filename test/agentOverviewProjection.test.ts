// 06.3-01 (AO-02/AO-04): the §6.2 pure projection table tests — every
// reachable lifecycle × turn × binding combination plus titles (§5.2),
// directory disambiguation (§5.2), counts (§6.4), and attention ranking
// (§5.4). agentoverview.md is normative for every expected label/detail.

import assert from "node:assert/strict";
import type { LifecycleState } from "../src/connection/lifecycle.js";
import type { SessionBinding } from "../src/connection/sessionBinding.js";
import {
  disambiguateDirectories,
  formatDescendantSummary,
  projectCard,
  projectCounts,
  rankByAttention,
  resolveTitle,
  type ProjectionInput,
} from "../src/agentOverview/projection.js";
import type { CardPrimaryState } from "../src/agentOverview/contract.js";
import type { TurnState } from "../src/domain/turn.js";

const ready: LifecycleState = { phase: "ready" };
const idle: TurnState = { phase: "idle" };
const provisional: SessionBinding = { state: "provisional", intent: { kind: "first-send" } };

function input(partial: Partial<ProjectionInput> = {}): ProjectionInput {
  return {
    lifecycle: ready,
    turn: idle,
    binding: provisional,
    creatingSession: false,
    stopping: false,
    pendingRequests: [],
    ...partial,
  };
}

// 21-02 (OVER-04/E4): the additive subagents segment and the descendant
// summary copy are HOST-computed — projectCounts stays root-only.
describe("agentOverviewProjection descendant summary + counts (21-02)", () => {
  it("projectCounts never emits the subagents segment (root-only input, OVER-04)", () => {
    const counts = projectCounts([
      { primary: "working", open: true },
      { primary: "needs-input", open: true },
    ]);
    assert.equal(counts.open, 2);
    assert.equal(counts.working, 1);
    assert.equal(counts.needsInput, 1);
    assert.equal("subagents" in counts, false, "the coordinator adds the segment, never projectCounts");
  });

  it("descendant summary copy: singular, plural, joined, omitted (E4)", () => {
    assert.equal(formatDescendantSummary({ pendingRequests: 1, unreadChildren: 0 }), "1 subagent needs input");
    assert.equal(formatDescendantSummary({ pendingRequests: 2, unreadChildren: 0 }), "2 subagents need input");
    assert.equal(formatDescendantSummary({ pendingRequests: 0, unreadChildren: 1 }), "1 with new activity");
    assert.equal(formatDescendantSummary({ pendingRequests: 0, unreadChildren: 3 }), "3 with new activity");
    assert.equal(
      formatDescendantSummary({ pendingRequests: 2, unreadChildren: 1 }),
      "2 subagents need input · 1 with new activity",
    );
    assert.equal(formatDescendantSummary({ pendingRequests: 0, unreadChildren: 0 }), undefined,
      "no descendant pending/unread omits the row entirely");
    assert.ok(!formatDescendantSummary({ pendingRequests: 5, unreadChildren: 2 })!.includes("error"),
      "never an error count (OVER-04)");
  });
});

// 22-06 (IDLE-02, T-22-07): the descendant rollup exposes REPORTED ERROR
// outcomes of children (idle ≠ success) — host-computed copy appended after
// the unread segment; global counts.errors stays root-only (OVER-04).
describe("agentOverviewProjection descendant reported-error segment (22-06, IDLE-02)", () => {
  it("error copy: singular, plural, joined, and omitted at zero", () => {
    assert.equal(
      formatDescendantSummary({ pendingRequests: 0, unreadChildren: 0, errorChildren: 1 }),
      "1 with a reported error",
      "singular error copy",
    );
    assert.equal(
      formatDescendantSummary({ pendingRequests: 0, unreadChildren: 0, errorChildren: 2 }),
      "2 with reported errors",
      "plural error copy",
    );
    assert.equal(
      formatDescendantSummary({ pendingRequests: 1, unreadChildren: 1, errorChildren: 1 }),
      "1 subagent needs input · 1 with new activity · 1 with a reported error",
      "joined: pending → unread → reported error",
    );
    assert.equal(
      formatDescendantSummary({ pendingRequests: 0, unreadChildren: 0, errorChildren: 0 }),
      undefined,
      "zero error facts omit the segment",
    );
    assert.equal(
      formatDescendantSummary({ pendingRequests: 0, unreadChildren: 1 }),
      "1 with new activity",
      "an absent error field adds no segment",
    );
  });
});

function primary(partial: Partial<ProjectionInput> = {}): CardPrimaryState {
  return projectCard(input(partial)).primary;
}

describe("agentOverviewProjection", () => {
  describe("§6.2 precedence table — every primary label is reachable", () => {
    const cases: readonly [string, CardPrimaryState, Partial<ProjectionInput>][] = [
      ["stopping beats everything", "stopping", {
        stopping: true,
        lifecycle: { phase: "crashed" },
        turn: { phase: "running" },
      }],
      ["crashed", "crashed", { lifecycle: { phase: "crashed" } }],
      ["generic error (no binding story)", "error", { lifecycle: { phase: "error" } }],
      ["signing-in (authenticating)", "signing-in", { lifecycle: { phase: "authenticating" } }],
      ["sign-in-required from lifecycle", "sign-in-required", { lifecycle: { phase: "auth-required" } }],
      ["session-creation-failed", "session-creation-failed", {
        lifecycle: { phase: "error" },
        binding: { state: "failed-open", reason: "error", intent: { kind: "first-send" } },
      }],
      ["session-unavailable (gone)", "session-unavailable", {
        binding: { state: "failed-open", sessionId: "s1", reason: "gone", intent: { kind: "historical-open", mode: "load" } },
      }],
      ["session-unavailable (unsupported)", "session-unavailable", {
        binding: { state: "failed-open", sessionId: "s1", reason: "unsupported", intent: { kind: "reconnect-restore" } },
      }],
      ["open-failed", "open-failed", {
        binding: { state: "failed-open", sessionId: "s1", reason: "cancelled", intent: { kind: "historical-open", mode: "resume" } },
      }],
      ["restore-failed", "restore-failed", {
        binding: { state: "failed-open", sessionId: "s1", reason: "error", intent: { kind: "reconnect-restore" } },
      }],
      ["connecting", "connecting", { lifecycle: { phase: "connecting" } }],
      ["opening-session", "opening-session", {
        binding: { state: "opening-existing", sessionId: "s1", intent: { kind: "historical-open", mode: "load" } },
      }],
      ["restoring-session", "restoring-session", {
        binding: { state: "restoration-required", sessionId: "s1", intent: { kind: "reconnect-restore" }, transcript: "retain" },
      }],
      ["creating-session", "creating-session", { creatingSession: true }],
      ["cancelling", "cancelling", { turn: { phase: "cancelRequested", pending: 1 } }],
      ["needs-input (waiting turn)", "needs-input", { turn: { phase: "waiting", pending: 1 } }],
      ["working", "working", { turn: { phase: "running" } }],
      ["ready", "ready", {}],
    ];

    for (const [name, expected, partial] of cases) {
      it(`produces ${expected} — ${name}`, () => {
        assert.equal(primary(partial), expected);
      });
    }

    it("precedence is total: stopping outranks crashed, crashed outranks failed-open", () => {
      assert.equal(primary({
        stopping: true,
        lifecycle: { phase: "crashed" },
        binding: { state: "failed-open", sessionId: "s1", reason: "gone", intent: { kind: "historical-open", mode: "load" } },
      }), "stopping");
      assert.equal(primary({
        lifecycle: { phase: "crashed" },
        binding: { state: "failed-open", sessionId: "s1", reason: "gone", intent: { kind: "historical-open", mode: "load" } },
      }), "crashed");
    });
  });

  describe("§6.3 turn phases are never grouped with running", () => {
    it("waiting is Needs input, not Working", () => {
      assert.equal(primary({ turn: { phase: "waiting", pending: 2 } }), "needs-input");
    });
    it("cancelRequested beats waiting", () => {
      assert.equal(primary({ turn: { phase: "cancelRequested", pending: 1 } }), "cancelling");
    });
    it("running is Working", () => {
      assert.equal(primary({ turn: { phase: "running" } }), "working");
    });
    it("idle turn on ready lifecycle with established binding is Ready", () => {
      assert.equal(primary({
        binding: { state: "established", sessionId: "s1", intent: { kind: "first-send" } },
      }), "ready");
    });
  });

  describe("§6.2 failed-open intent split", () => {
    it("first-send failure → Session creation failed, without a session id", () => {
      const card = projectCard(input({
        binding: { state: "failed-open", reason: "error", intent: { kind: "first-send" } },
      }));
      assert.equal(card.primary, "session-creation-failed");
    });
    it("gone → Session unavailable with 'Previous session no longer exists'", () => {
      const card = projectCard(input({
        binding: { state: "failed-open", sessionId: "s1", reason: "gone", intent: { kind: "historical-open", mode: "load" } },
      }));
      assert.equal(card.primary, "session-unavailable");
      assert.match(card.detail ?? "", /Previous session no longer exists/);
    });
    it("unsupported → 'Agent cannot restore this session'", () => {
      const card = projectCard(input({
        binding: { state: "failed-open", sessionId: "s1", reason: "unsupported", intent: { kind: "historical-open", mode: "resume" } },
      }));
      assert.equal(card.primary, "session-unavailable");
      assert.match(card.detail ?? "", /Agent cannot restore this session/);
    });
    it("historical-open error or cancelled → Open failed", () => {
      for (const reason of ["error", "cancelled"] as const) {
        assert.equal(primary({
          binding: { state: "failed-open", sessionId: "s1", reason, intent: { kind: "historical-open", mode: "load" } },
        }), "open-failed");
      }
    });
    it("reconnect-restore failure → Restore failed", () => {
      assert.equal(primary({
        binding: { state: "failed-open", sessionId: "s1", reason: "error", intent: { kind: "reconnect-restore" } },
      }), "restore-failed");
    });
    it("failed-open beats generic lifecycle error", () => {
      assert.equal(primary({
        lifecycle: { phase: "error" },
        binding: { state: "failed-open", sessionId: "s1", reason: "gone", intent: { kind: "reconnect-restore" } },
      }), "session-unavailable");
    });
  });

  describe("§6.3 pending request queue", () => {
    it("several pending requests stay one card with a queue summary", () => {
      const card = projectCard(input({
        turn: { phase: "running" },
        pendingRequests: [
          { kind: "permission" },
          { kind: "permission" },
          { kind: "elicitation-form" },
        ],
      }));
      assert.equal(card.primary, "needs-input");
      assert.equal(card.detail, "2 permissions · 1 question");
    });
    it("partially answered queue stays Needs input with remaining summary", () => {
      const card = projectCard(input({
        pendingRequests: [
          { kind: "permission", settled: true },
          { kind: "elicitation-form" },
        ],
      }));
      assert.equal(card.primary, "needs-input");
      assert.equal(card.detail, "1 question");
    });
    it("settled URL flow is not presented as unanswered", () => {
      const card = projectCard(input({
        pendingRequests: [{ kind: "elicitation-url", settled: true }],
      }));
      assert.equal(card.primary, "ready");
    });
    it("unanswered URL elicitation is user input", () => {
      const card = projectCard(input({
        pendingRequests: [{ kind: "elicitation-url" }],
      }));
      assert.equal(card.primary, "needs-input");
    });
    it("waiting turn with no known requests uses the fallback detail", () => {
      const card = projectCard(input({ turn: { phase: "waiting", pending: 1 } }));
      assert.equal(card.primary, "needs-input");
      assert.equal(card.detail, "Agent is waiting for a response");
    });
    it("all requests answered returns to the turn state", () => {
      assert.equal(primary({
        turn: { phase: "running" },
        pendingRequests: [{ kind: "permission", settled: true }],
      }), "working");
    });
  });

  describe("§6.2 creating/stopping operation flags", () => {
    it("creatingSession is Creating session with 'Preparing the first message', never Ready/Working", () => {
      const card = projectCard(input({ creatingSession: true }));
      assert.equal(card.primary, "creating-session");
      assert.equal(card.detail, "Preparing the first message");
      assert.equal(primary({ creatingSession: true, turn: { phase: "running" } }), "creating-session");
    });
    it("stopping → Stopping with 'Closing conversation'", () => {
      const card = projectCard(input({ stopping: true }));
      assert.equal(card.primary, "stopping");
      assert.equal(card.detail, "Closing conversation");
    });
  });

  describe("§6.2 unreachable combination fallback", () => {
    it("running turn on a non-ready lifecycle is State unavailable, never Ready", () => {
      const card = projectCard(input({
        lifecycle: { phase: "connecting" },
        turn: { phase: "running" },
      }));
      assert.equal(card.primary, "state-unavailable");
    });
    it("closed lifecycle is not presented as Ready", () => {
      assert.equal(primary({ lifecycle: { phase: "closed" } }), "state-unavailable");
    });
  });

  describe("§5.2 title precedence", () => {
    it("user title beats session title beats historical title", () => {
      assert.equal(resolveTitle({
        userTitle: "Mine",
        sessionTitle: "Agent's",
        historicalTitle: "Old",
        fallbackOrdinal: 1,
      }), "Mine");
      assert.equal(resolveTitle({
        sessionTitle: "Agent's",
        historicalTitle: "Old",
        fallbackOrdinal: 1,
      }), "Agent's");
      assert.equal(resolveTitle({ historicalTitle: "Old", fallbackOrdinal: 1 }), "Old");
    });
    it("empty session title falls through to the next rung", () => {
      assert.equal(resolveTitle({ sessionTitle: "", historicalTitle: "Old", fallbackOrdinal: 1 }), "Old");
    });
    it("fallback ordinal produces 'Conversation N'", () => {
      assert.equal(resolveTitle({ fallbackOrdinal: 3 }), "Conversation 3");
    });
    it("two same-agent provisionals get distinct stable ordinals", () => {
      const a = resolveTitle({ fallbackOrdinal: 3 });
      const b = resolveTitle({ fallbackOrdinal: 4 });
      assert.equal(a, "Conversation 3");
      assert.equal(b, "Conversation 4");
      assert.notEqual(a, b);
    });
  });

  describe("§5.2 directory collision disambiguation", () => {
    it("unique basenames keep their basename", () => {
      assert.deepEqual(disambiguateDirectories(["/a/x/app", "/a/y/tool"]), ["app", "tool"]);
    });
    it("colliding basenames get the shortest distinguishing parent path", () => {
      assert.deepEqual(disambiguateDirectories(["/a/x/app", "/b/y/app"]), ["x/app", "y/app"]);
    });
    it("disambiguates only as far as needed", () => {
      assert.deepEqual(disambiguateDirectories(["/a/x/app", "/b/x/app", "/c/z/other"]), ["a/x/app", "b/x/app", "other"]);
    });
    it("Windows separators are handled per path family", () => {
      assert.deepEqual(disambiguateDirectories(["C:\\work\\one\\app", "C:\\home\\two\\app"]), [
        "one\\app",
        "two\\app",
      ]);
    });
    it("identical paths are one directory: both labels stay the basename", () => {
      assert.deepEqual(disambiguateDirectories(["/w/app", "/w/app"]), ["app", "app"]);
      assert.deepEqual(
        disambiguateDirectories(["C:\\work\\app", "C:\\work\\app"]),
        ["app", "app"],
      );
    });
    it("identical paths still disambiguate against a different directory sharing the basename", () => {
      assert.deepEqual(
        disambiguateDirectories(["/a/app", "/b/app", "/a/app"]),
        ["a/app", "b/app", "a/app"],
      );
      assert.deepEqual(
        disambiguateDirectories(["/w/app", "/w/app", "/x/other/app"]),
        ["w/app", "w/app", "other/app"],
      );
    });
  });

  describe("§6.4 summary counts", () => {
    it("counts open/working/needsInput, omits zero optionals", () => {
      const counts = projectCounts([
        { primary: "ready", open: true },
        { primary: "working", open: true },
        { primary: "needs-input", open: true },
        { primary: "sign-in-required", open: true },
      ]);
      assert.deepEqual(counts, { open: 4, working: 1, needsInput: 2 });
    });
    it("errors are separate from needs-input; sign-in-required is needs input", () => {
      const counts = projectCounts([
        { primary: "crashed", open: true },
        { primary: "restore-failed", open: true },
        { primary: "sign-in-required", open: true },
      ]);
      assert.deepEqual(counts, { open: 3, needsInput: 1, errors: 2 });
    });
    it("closing cards are excluded from open and counted as closing", () => {
      const counts = projectCounts([
        { primary: "stopping", open: true, closing: true },
        { primary: "ready", open: true },
      ]);
      assert.deepEqual(counts, { open: 1, closing: 1 });
    });
    it("retained failed conversations stay open", () => {
      const counts = projectCounts([{ primary: "session-unavailable", open: true }]);
      assert.deepEqual(counts, { open: 1, errors: 1 });
    });
  });

  describe("§5.4 Quick Pick attention ranking", () => {
    const cards = [
      { id: "a", primary: "ready" as CardPrimaryState, unread: false },
      { id: "b", primary: "working" as CardPrimaryState, unread: true },
      { id: "c", primary: "needs-input" as CardPrimaryState, unread: false },
      { id: "d", primary: "crashed" as CardPrimaryState, unread: false },
      { id: "e", primary: "sign-in-required" as CardPrimaryState, unread: true },
      { id: "f", primary: "session-unavailable" as CardPrimaryState, unread: false },
      { id: "g", primary: "working" as CardPrimaryState, unread: false },
    ];
    it("groups needs-input > crash/recovery > unread > other, one group only", () => {
      assert.deepEqual(
        rankByAttention(cards).map((c) => c.id),
        ["c", "e", "d", "f", "b", "a", "g"],
      );
    });
    it("keeps creation order inside a group", () => {
      const ordered = rankByAttention([
        { id: "x", primary: "working" as CardPrimaryState, unread: false },
        { id: "y", primary: "working" as CardPrimaryState, unread: false },
      ]);
      assert.deepEqual(ordered.map((c) => c.id), ["x", "y"]);
    });
  });
});
