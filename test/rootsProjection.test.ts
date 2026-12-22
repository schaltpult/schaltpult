// 47-04 (NAV-02/NAV-07/NAV-09): the pure roots projection — title precedence,
// truthful counts, stable order and the successor/attention helpers.

import assert from "node:assert/strict";
import {
  BROWSER_EMPTY_BODY,
  BROWSER_ROOTS_ACTIONS,
  attentionInputsOf,
  buildRootSnapshot,
  successorOf,
  type RootFacts,
} from "../src/agentOverview/rootsProjection.js";
import { provisionalBinding } from "../src/connection/sessionBinding.js";

function root(overrides: Partial<RootFacts> = {}): RootFacts {
  return {
    chatId: "chat-1",
    agentName: "demo-agent",
    agentDisplayName: "Demo Agent",
    cwd: "/work/one",
    lifecycle: { phase: "ready" } as RootFacts["lifecycle"],
    turn: { phase: "idle" } as RootFacts["turn"],
    binding: provisionalBinding(),
    creatingSession: false,
    stopping: false,
    pendingRequests: [],
    ordinal: 1,
    unread: false,
    hasDraft: false,
    queued: 0,
    background: 0,
    ...overrides,
  };
}

const none = { t: "none" } as const;

describe("rootsProjection (47-04)", () => {
  it("title precedence: user > session > historical > the stable ordinal", () => {
    const snapshot = buildRootSnapshot({
      roots: [
        root({ chatId: "a", userTitle: "Mine", sessionTitle: "Agent's", historicalTitle: "Old", ordinal: 1 }),
        root({ chatId: "b", cwd: "/work/two", sessionTitle: "Agent's", historicalTitle: "Old", ordinal: 2 }),
        root({ chatId: "c", cwd: "/work/three", historicalTitle: "Old", ordinal: 3 }),
        root({ chatId: "d", cwd: "/work/four", ordinal: 4 }),
      ],
      selection: none,
    });
    assert.deepEqual(snapshot.cards.map((card) => card.title), ["Mine", "Agent's", "Old", "Conversation 4"]);
  });

  it("counts: needs-input includes sign-in-required; working/errors/closing are truthful", () => {
    const snapshot = buildRootSnapshot({
      roots: [
        root({ chatId: "needs", turn: { phase: "waiting" } as RootFacts["turn"] }),
        root({
          chatId: "signin",
          cwd: "/work/two",
          binding: { state: "auth-required", intent: { kind: "first-send" } },
        }),
        root({ chatId: "working", cwd: "/work/three", turn: { phase: "running" } as RootFacts["turn"] }),
        root({
          chatId: "crashed",
          cwd: "/work/four",
          lifecycle: { phase: "crashed" } as RootFacts["lifecycle"],
        }),
        root({ chatId: "closing", cwd: "/work/five", stopping: true }),
      ],
      selection: none,
    });
    assert.deepEqual(snapshot.counts, { open: 4, working: 1, needsInput: 2, errors: 1, closing: 1 });
  });

  it("keeps stable creation order and the browser action hint on every card", () => {
    const snapshot = buildRootSnapshot({
      roots: [root({ chatId: "z" }), root({ chatId: "a", cwd: "/work/two" })],
      selection: none,
    });
    assert.deepEqual(snapshot.cards.map((card) => card.chatId), ["z", "a"]);
    for (const card of snapshot.cards) assert.deepEqual(card.permittedActions, BROWSER_ROOTS_ACTIONS);
  });

  it("omits children/descendant rows when the browser supplies none and carries the empty copy", () => {
    const snapshot = buildRootSnapshot({ roots: [root()], selection: none, emptyBody: BROWSER_EMPTY_BODY });
    assert.equal(snapshot.emptyBody, BROWSER_EMPTY_BODY);
    assert.equal(snapshot.cards[0].children, undefined);
    assert.equal(snapshot.cards[0].descendantSummary, undefined);
  });

  it("carries the truthful activity time only when one exists (E2)", () => {
    const snapshot = buildRootSnapshot({
      roots: [
        root({ chatId: "stamped", lastActivityAt: 1_796_000_000_000 }),
        root({ chatId: "quiet", cwd: "/work/two" }),
      ],
      selection: none,
    });
    assert.equal(snapshot.cards[0].lastActivityAt, 1_796_000_000_000);
    assert.equal("lastActivityAt" in snapshot.cards[1], false);
  });

  it("empty input yields an empty snapshot with explicit counts and copy", () => {
    const snapshot = buildRootSnapshot({ roots: [], selection: none, emptyBody: BROWSER_EMPTY_BODY });
    assert.deepEqual(snapshot.cards, []);
    assert.deepEqual(snapshot.counts, { open: 0 });
    assert.equal(snapshot.emptyBody, BROWSER_EMPTY_BODY);
    assert.deepEqual(snapshot.selection, none);
    assert.equal("confirmations" in snapshot, false);
  });

  it("detailFor overrides only the signing-in card copy (O3 browser seam)", () => {
    const snapshot = buildRootSnapshot({
      roots: [
        root({ chatId: "auth", lifecycle: { phase: "authenticating" } as RootFacts["lifecycle"] }),
        root({ chatId: "ready", cwd: "/work/two" }),
      ],
      selection: none,
      detailFor: (fact, detail) =>
        fact.lifecycle.phase === "authenticating" ? "Open this conversation to sign in." : detail,
    });
    assert.equal(snapshot.cards[0].primary, "signing-in");
    assert.equal(snapshot.cards[0].detail, "Open this conversation to sign in.");
    assert.notEqual(snapshot.cards[1].detail, "Open this conversation to sign in.");
  });

  it("attention inputs mirror the card projection and count unsettled requests", () => {
    const snapshot = buildRootSnapshot({
      roots: [
        root({
          chatId: "one",
          turn: { phase: "waiting" } as RootFacts["turn"],
          unread: true,
          generation: 7,
          pendingRequests: [{ kind: "permission" }, { kind: "permission", settled: true }],
        }),
      ],
      selection: none,
    });
    assert.equal(snapshot.cards[0].primary, "needs-input");
    const inputs = attentionInputsOf({
      roots: [
        root({
          chatId: "one",
          turn: { phase: "waiting" } as RootFacts["turn"],
          unread: true,
          generation: 7,
          pendingRequests: [{ kind: "permission" }, { kind: "permission", settled: true }],
        }),
      ],
      selection: none,
    });
    assert.deepEqual(inputs, [{
      chatId: "one",
      generation: 7,
      ownPrimary: "needs-input",
      ownPendingRequests: 1,
      ownUnread: true,
      descendants: [],
    }]);
  });

  it("successorOf: next, else previous, else none", () => {
    assert.equal(successorOf(["a", "b", "c"], "b"), "c");
    assert.equal(successorOf(["a", "b"], "b"), "a");
    assert.equal(successorOf(["a"], "a"), undefined);
    assert.equal(successorOf([], "x"), undefined);
    assert.equal(successorOf(["a", "b"], "missing"), undefined);
  });

  it("carries unsettled request kinds only, dropping settled ones", () => {
    const snapshot = buildRootSnapshot({
      roots: [root({
        pendingRequests: [
          { kind: "permission" },
          { kind: "elicitation-form", settled: true },
          { kind: "elicitation-url" },
        ],
      })],
      selection: none,
    });
    // Browser-only carrier (Phase 48 strip): absent from the shared contract type until GREEN.
    const carried = (snapshot.cards[0] as { pendingRequests?: readonly string[] }).pendingRequests;
    assert.deepEqual(carried, ["permission", "elicitation-url"]);
  });

  it("serializes kinds only — no payload, prompt or URL text reaches the card", () => {
    const snapshot = buildRootSnapshot({
      roots: [root({
        pendingRequests: [
          { kind: "permission", payload: { command: "rm -rf /" } },
          { kind: "elicitation-url", url: "https://example.test/secret" },
        ] as unknown as RootFacts["pendingRequests"],
      })],
      selection: none,
    });
    const carried = (snapshot.cards[0] as { pendingRequests?: readonly unknown[] }).pendingRequests;
    assert.deepEqual(carried, ["permission", "elicitation-url"]);
    assert.equal(JSON.stringify(snapshot.cards[0]).includes("example.test/secret"), false);
    assert.equal(JSON.stringify(snapshot.cards[0]).includes("rm -rf"), false);
  });
});
