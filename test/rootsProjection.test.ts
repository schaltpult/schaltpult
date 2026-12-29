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
import type { PendingRequest } from "../src/agentOverview/projection.js";
import { root } from "./support/rootFacts.js";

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
    assert.deepEqual(snapshot.cards[0].pendingRequests, ["permission", "elicitation-url"]);
  });

  it("serializes kinds only — no payload, prompt or URL text reaches the card", () => {
    // Runtime payload carried on a request is stripped by the projection; the
    // request type itself declares only kind/settled.
    type PayloadBearingRequest = PendingRequest & { payload?: unknown; url?: string };
    const snapshot = buildRootSnapshot({
      roots: [root({
        pendingRequests: [
          { kind: "permission", payload: { command: "rm -rf /" } },
          { kind: "elicitation-url", url: "https://example.test/secret" },
        ] as PayloadBearingRequest[],
      })],
      selection: none,
    });
    assert.deepEqual(snapshot.cards[0].pendingRequests, ["permission", "elicitation-url"]);
    assert.equal(JSON.stringify(snapshot.cards[0]).includes("example.test/secret"), false);
    assert.equal(JSON.stringify(snapshot.cards[0]).includes("rm -rf"), false);
  });

  it("carries the scheduled message count only when there are some", () => {
    const snapshot = buildRootSnapshot({
      roots: [
        root({ chatId: "scheduled", scheduled: 2 }),
        root({ chatId: "plain", cwd: "/work/two" }),
      ],
      selection: none,
    });
    assert.equal(snapshot.cards[0]!.scheduled, 2);
    assert.equal("scheduled" in snapshot.cards[1]!, false);
  });
});
