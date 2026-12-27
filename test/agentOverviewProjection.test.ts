// 06.3-01 (AO-02/AO-04): the §6.2 pure projection table tests — every
// reachable lifecycle × turn × binding combination plus titles (§5.2),
// directory disambiguation (§5.2), counts (§6.4), and attention ranking
// (§5.4). agentoverview.md is normative for every expected label/detail.

import assert from "node:assert/strict";
import type { LifecycleState } from "../src/connection/lifecycle.js";
import type { SessionBinding } from "../src/connection/sessionBinding.js";
import {
  cardFolderLabel,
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
      ["generic error (no binding story)", "error", { lifecycle: { phase: "error" } }],
      ["signing-in (authenticating)", "signing-in", { lifecycle: { phase: "authenticating" } }],
      ["sign-in-required from lifecycle", "sign-in-required", { lifecycle: { phase: "auth-required" } }],
      ["connecting", "connecting", { lifecycle: { phase: "connecting" } }],
      ["opening-session", "opening-session", {
        binding: { state: "opening-existing", sessionId: "s1", intent: { kind: "historical-open", mode: "load" } },
      }],
      ["restoring-session", "restoring-session", {
        binding: { state: "restoration-required", sessionId: "s1", intent: { kind: "reconnect-restore" }, transcript: "retain" },
      }],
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
    it("cancelRequested beats waiting", () => {
      assert.equal(primary({ turn: { phase: "cancelRequested", pending: 1 } }), "cancelling");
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
  });

  describe("§5.2 directory collision disambiguation", () => {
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
  });

  it("names a card's folder only when it is not the directory of the project shown", () => {
    const card = { directoryLabel: "ws", directoryFull: "/code/ws" };
    assert.equal(cardFolderLabel(card, "/code/ws"), undefined);
    assert.equal(cardFolderLabel(card, "/other/ws"), "ws");
    assert.equal(cardFolderLabel(card, undefined), "ws");
    assert.equal(cardFolderLabel(card, ""), "ws");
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
  });
});
