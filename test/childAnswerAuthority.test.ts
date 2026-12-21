// 56-06 (SUB-06, T-56-15/T-56-16): the child answer authority matrix and the
// pending strip's child rows. Pure: one strict validator call per row against
// host facts, no server, no DOM beyond the shared fake DOM for the controller.
//
// Every refusal row must be a verdict refusal (zero dispatch → zero protocol
// frame, zero mutation); the accepted row of each answer variant must carry the
// typed original owner including the child id.
import assert from "node:assert/strict";
import { validateCommandAuthority } from "../src/server/commandAuthority.js";
import type { AuthorityFacts } from "../src/server/authority/types.js";
import type { PanelHostState } from "../src/wire/intentValidator.js";
import { buildRootSnapshot } from "../src/agentOverview/rootsProjection.js";
import { projectPendingStrip } from "../src/agentOverview/pendingStrip.js";
import {
  createPendingRequestsStrip,
  type PendingRequestsStrip,
} from "../src/webapp/pendingRequestsStrip.js";
import { Element as FakeElementBase, minimalContext, type Element as FakeElement } from "./support/fakeDom.js";
import { root } from "./support/rootFacts.js";

const tabId = "tab-child-answers";

type LiveCard = {
  kind: "permission" | "elicitation";
  requestId: string | number;
  interactionId: string;
  childId?: string;
};

/** The live pending set the channel projects from the aggregate. */
const CARDS: readonly LiveCard[] = [
  { kind: "permission", requestId: 1, interactionId: "child-interaction", childId: "kid-1" },
  { kind: "elicitation", requestId: "1", interactionId: "child-form", childId: "kid-2" },
  { kind: "permission", requestId: "root-req", interactionId: "root-interaction" },
];

/** Lookups and effects: a refusal must never increment `mutations`. */
type Spy = { lookups: number; mutations: number };

function facts(spy: Spy, overrides: Partial<AuthorityFacts> = {}): AuthorityFacts {
  return {
    lease: () => "active",
    tabId: () => tabId,
    boundProjectId: () => undefined,
    projectExists: (projectId) => projectId === "p1",
    chatExists: (projectId, chatId) => projectId === "p1" && chatId === "c1",
    generationOf: (projectId, chatId) => (projectId === "p1" && chatId === "c1" ? 3 : undefined),
    turnTokenOf: () => undefined,
    // The full owner tuple decides whether ONE card is live. Numeric 1 and
    // string "1" are distinct (`===`), and a missing childId never matches a
    // child card.
    requestOwnerOf: (projectId, chatId, requestId, interactionId, childId) => {
      spy.lookups++;
      if (projectId !== "p1" || chatId !== "c1") return "unknown";
      const card = CARDS.find(candidate =>
        candidate.requestId === requestId
        && candidate.interactionId === interactionId
        && candidate.childId === childId);
      return card === undefined ? "unknown" : "live";
    },
    childIdsByChat: (projectId): Record<string, readonly string[]> =>
      (projectId === "p1" ? { c1: ["kid-1", "kid-2", "ig:kid-1"] } : {}),
    authRetryable: () => false,
    authFlowState: () => undefined,
    ...overrides,
  };
}

/** The child view gates exactly the displayed child's cards (host facts). */
function childState(): PanelHostState {
  return {
    view: "show-child",
    chatId: "c1",
    live: false,
    crashed: false,
    openChatIds: ["c1"],
    childIdsByChat: { c1: ["kid-1", "kid-2"] },
    pendingCloseChatId: undefined,
    pendingForm: undefined,
    pendingRemoveAgent: undefined,
    authFlow: undefined,
    pendingInteractions: [
      { kind: "permission", interactionId: "child-interaction", childId: "kid-1", options: ["allow", "reject"] },
      { kind: "elicitation", interactionId: "child-form", childId: "kid-2", options: [], mode: "form" },
      { kind: "elicitation", interactionId: "child-url", childId: "kid-2", options: [], mode: "url" },
    ],
  };
}

function permission(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    command: "chat/permission-answer",
    projectId: "p1",
    tabId,
    chatId: "c1",
    requestId: 1,
    generation: 3,
    interactionId: "child-interaction",
    optionId: "allow",
    childId: "kid-1",
    ...extra,
  };
}

function elicitation(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    command: "chat/elicitation-answer",
    projectId: "p1",
    tabId,
    chatId: "c1",
    requestId: "1",
    generation: 3,
    interactionId: "child-form",
    action: "accept",
    content: { note: "hi" },
    childId: "kid-2",
    ...extra,
  };
}

function urlResult(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    command: "chat/url-open-result",
    projectId: "p1",
    tabId,
    chatId: "c1",
    interactionId: "child-url",
    generation: 3,
    outcome: "opened",
    childId: "kid-2",
    ...extra,
  };
}

describe("child answer authority matrix (56-06)", () => {
  it("accepts one answer per variant under the exact child owner tuple", () => {
    const spy: Spy = { lookups: 0, mutations: 0 };
    for (const [envelope, childId] of [
      [permission(), "kid-1"],
      [elicitation(), "kid-2"],
      [urlResult(), "kid-2"],
    ] as const) {
      const verdict = validateCommandAuthority(envelope, facts(spy), childState());
      assert.equal(verdict.ok, true, `${String(envelope.command)} accepted`);
      if (verdict.ok && verdict.command.target.kind === "answer") assert.equal(verdict.command.target.childId, childId);
      else if (verdict.ok && verdict.command.target.kind === "elicitation") assert.equal(verdict.command.target.childId, childId);
      else assert.fail("a child answer target");
      spy.mutations++;
    }
    assert.equal(spy.mutations, 3);
    assert.ok(spy.lookups >= 2, "each answer variant consults the owner lookup");
  });

  it("refuses every cross-owner and id-kind claim with no effect", () => {
    const refusals: [Record<string, unknown>, RegExp][] = [
      // A root-shaped answer can never match a child card.
      [permission({ childId: undefined }), /request owner is not live/],
      [elicitation({ childId: undefined }), /request owner is not live/],
      // A child claim on a root card is refused.
      [permission({ childId: "kid-1", interactionId: "root-interaction", requestId: "root-req" }), /request owner is not live/],
      // A wrong interaction id.
      [permission({ interactionId: "child-form" }), /request owner is not live/],
      // Numeric 1 where the card carries the string "1" and the reverse.
      [elicitation({ requestId: 1 }), /request owner is not live/],
      [permission({ requestId: "1" }), /request owner is not live/],
      // A stale runtime generation.
      [permission({ generation: 4 }), /stale runtime generation/],
      // A child that is not an announced member of this chat.
      [permission({ childId: "kid-unknown" }), /child card with an unannounced owner/],
      // The host-minted idle-group row is never a request owner.
      [permission({ childId: "ig:kid-1" }), /child card with an unannounced owner/],
      // An over-long child id.
      [permission({ childId: `kid-${"x".repeat(130)}` }), /bounded child owner/],
      // An unknown key dies before any lookup.
      [permission({ runtimeId: "forged" }), /unexpected field|unknown key/],
      // A foreign project is refused before any membership of ours is read.
      [permission({ projectId: "p2" }), /unknown project/],
    ];
    for (const [envelope, reason] of refusals) {
      const spy: Spy = { lookups: 0, mutations: 0 };
      const verdict = validateCommandAuthority(envelope, facts(spy), childState());
      assert.equal(verdict.ok, false, `${String(envelope.command)} refused: ${JSON.stringify(envelope)}`);
      if (!verdict.ok) assert.match(verdict.reason, reason, JSON.stringify(envelope));
      assert.equal(spy.mutations, 0, "a refusal never dispatches");
    }
    // The same rows for the elicitation and URL variants.
    const elicitationRefusals: [Record<string, unknown>, RegExp][] = [
      [elicitation({ childId: "kid-1" }), /request owner is not live/],
      [elicitation({ generation: 4 }), /stale runtime generation/],
      // url-open-result has no request-owner lookup: the channel re-reads the
      // card at dispatch, so its authority rows are the child claim and the
      // generation. The card's own child is proven by the real-server suite.
      [urlResult({ childId: "kid-unknown" }), /child card with an unannounced owner/],
      [urlResult({ generation: 4 }), /stale runtime generation/],
    ];
    for (const [envelope, reason] of elicitationRefusals) {
      const spy: Spy = { lookups: 0, mutations: 0 };
      const verdict = validateCommandAuthority(envelope, facts(spy), childState());
      assert.equal(verdict.ok, false, `${String(envelope.command)} refused`);
      if (!verdict.ok) assert.match(verdict.reason, reason);
      assert.equal(spy.mutations, 0);
    }
  });

  it("fails closed on a disconnected lease and a foreign bound project", () => {
    for (const overrides of [
      { lease: () => "disconnected" as const },
      { lease: () => "superseded" as const },
      { boundProjectId: () => "p2" },
    ]) {
      const spy: Spy = { lookups: 0, mutations: 0 };
      const verdict = validateCommandAuthority(permission(), facts(spy, overrides), childState());
      assert.equal(verdict.ok, false);
      assert.equal(spy.lookups, 0, "refused before any card lookup");
      assert.equal(spy.mutations, 0);
    }
  });

  it("requires the child membership table: absent membership refuses a child claim", () => {
    const spy: Spy = { lookups: 0, mutations: 0 };
    const verdict = validateCommandAuthority(permission(), facts(spy, { childIdsByChat: undefined }), childState());
    assert.equal(verdict.ok, false);
    if (!verdict.ok) assert.match(verdict.reason, /child card with an unannounced owner/);
    assert.equal(spy.mutations, 0);
  });
});

// --- reachable attention: the pending strip's child rows --------------------

function child(childId: string, title: string, overrides: Record<string, unknown> = {}) {
  return {
    childId,
    title,
    workStateTag: "running",
    errorTag: false,
    unread: false,
    needsInput: true,
    cancelPermitted: true,
    depth: 1,
    ancestorTitles: [],
    ancestorIds: [],
    hidden: false,
    ...overrides,
  };
}

function snapshot() {
  return buildRootSnapshot({
    roots: [
      root("presented", {
        sessionTitle: "Presented",
        children: [
          child("kid-1", "Researcher", { stateLabel: "Running" }),
          child("kid-2", "Silent", { stateLabel: "Running", hidden: true }),
          child("kid-3", "Idle One", { needsInput: false, stateLabel: "Idle" }),
          child("ig:kid-4", "Inactive subagents (1)", { hidden: true, idleGroup: { groupId: "ig:kid-4", label: "Inactive subagents (1)", count: 1 } }),
        ] as never,
      }),
      root("other", { ordinal: 2, sessionTitle: "Other", pendingRequests: [{ kind: "permission" }] }),
    ],
    selection: { t: "none" },
  });
}

describe("pending strip child rows (56-06)", () => {
  it("adds one row per other child of the presented root that needs input", () => {
    const withChild = projectPendingStrip(snapshot(), "presented", "kid-1");
    const childRows = withChild.rows.filter((row) => row.childId !== undefined);
    assert.deepEqual(childRows.map((row) => [row.chatId, row.childId, row.title, row.summary, row.kind]), [
      ["presented", "kid-2", "Silent", "Subagent request", "subagent"],
    ]);
    // The displayed child itself, an idle child and an idle-group row never
    // get a row; the other root keeps its own single root row.
    assert.equal(withChild.rows.some((row) => row.childId === "kid-1"), false);
    assert.equal(withChild.rows.some((row) => row.childId === "kid-3"), false);
    assert.equal(withChild.rows.some((row) => row.title === "Inactive subagents (1)"), false);
    assert.deepEqual(withChild.rows.filter((row) => row.chatId === "other").map((row) => row.childId), [undefined]);
  });

  it("activates a child row through the child selection intent and a root row unchanged", () => {
    const env = minimalContext();
    const doc = env.context.document as { createElement(tag: string): FakeElement };
    const region = doc.createElement("section");
    const list = doc.createElement("ul");
    const holder = globalThis as { document?: unknown };
    const backup = holder.document;
    holder.document = env.context.document;
    const opened: [string, string | undefined][] = [];
    let strip: PendingRequestsStrip | undefined;
    try {
      strip = createPendingRequestsStrip({
        region: region as unknown as HTMLElement,
        list: list as unknown as HTMLElement,
        overflow: doc.createElement("p") as unknown as HTMLElement,
        status: doc.createElement("p") as unknown as HTMLElement,
        onOpen: (chatId, childId) => opened.push([chatId, childId]),
        focusFallback: () => null,
      });
      strip.render([
        { chatId: "presented", childId: "kid-2", title: "Silent", agentDisplayName: "Demo Agent", kind: "subagent", requestCount: 1, summary: "Subagent request" },
        { chatId: "other", title: "Other", agentDisplayName: "Demo Agent", kind: "permission", requestCount: 1, summary: "Permission request" },
      ], false, true);

      const items = list.children;
      assert.equal(items.length, 2, "a child row and a root row coexist");
      assert.equal(items[0]!.dataset.childId, "kid-2");
      assert.equal(items[0]!.dataset.chatId, "presented");
      assert.equal(items[1]!.dataset.childId, undefined);

      items[0]!.querySelector(".pending-request-open")!.click();
      items[1]!.querySelector(".pending-request-open")!.click();
      assert.deepEqual(opened, [["presented", "kid-2"], ["other", undefined]]);
    } finally {
      strip?.dispose();
      holder.document = backup;
    }
  });
});
