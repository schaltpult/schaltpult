// 48-15 (TAB-04, T-48-37/T-48-38): an answer is authorized only when the
// claimed requestId, interactionId and child identity name the SAME live root
// card of the claimed chat in the live generation. A requestId of card A with
// an interactionId of card B is refused before any handler effect; a reused raw
// request id in a new generation never inherits the old interaction owner.

import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { client, type ClientConnection } from "@agentclientprotocol/sdk/unstable";
import { validateCommandAuthority } from "../src/server/commandAuthority.js";
import type { AuthorityFacts } from "../src/server/authority/types.js";
import type { PanelHostState } from "../src/wire/intentValidator.js";
import { createChatAggregate } from "../src/chat/chatAggregate.js";
import type { ChatAggregate, ChatHooks } from "../src/chat/chatTypes.js";
import { isAuthRequired } from "../src/util/errors.js";
import type { SpawnedAgent } from "../src/connection/spawnTypes.js";
import { createMockAgent } from "./mocks/agent.js";
import { TEST_CLIENT_VERSION, testV1Connection } from "./support/testInitialize.js";
import type { AcpPeer } from "../src/protocol/peer.js";
import { noopLog } from "../src/util/log.js";

const tabId = "tab-race";

type LiveCard = {
  kind: "permission" | "elicitation";
  requestId: string | number;
  interactionId: string;
  childId?: string;
};

/** The paired owner lookup the channel implements over live pending cards. */
function ownerOf(cards: readonly LiveCard[], projectId: string, chatId: string, requestId: string | number, interactionId: string, childId?: string): "live" | "unknown" {
  if (projectId !== "p1" || chatId !== "c1") return "unknown";
  const card = cards.find(candidate =>
    candidate.requestId === requestId
    && candidate.interactionId === interactionId
    && candidate.childId === childId);
  return card === undefined ? "unknown" : "live";
}

function pairedFacts(cards: readonly LiveCard[], overrides: Partial<AuthorityFacts> = {}): AuthorityFacts {
  return {
    lease: () => "active",
    tabId: () => tabId,
    boundProjectId: () => undefined,
    projectExists: (projectId: string) => projectId === "p1",
    chatExists: (projectId: string, chatId: string) => projectId === "p1" && chatId === "c1",
    generationOf: (projectId: string, chatId: string) => (projectId === "p1" && chatId === "c1" ? 3 : undefined),
    turnTokenOf: () => undefined,
    requestOwnerOf: (projectId: string, chatId: string, requestId: string | number, interactionId: string, childId?: string) =>
      ownerOf(cards, projectId, chatId, requestId, interactionId, childId),
    authRetryable: () => false,
    authFlowState: () => undefined,
    ...overrides,
  };
}

function panelState(): PanelHostState {
  return {
    view: "show-chat",
    chatId: "c1",
    live: true,
    crashed: false,
    openChatIds: ["c1"],
    pendingCloseChatId: undefined,
    pendingForm: undefined,
    pendingRemoveAgent: undefined,
    authFlow: undefined,
    pendingInteractions: [
      { kind: "permission", interactionId: "interaction-1", options: ["allow", "reject"] },
      { kind: "permission", interactionId: "interaction-2", options: ["allow", "reject"] },
      { kind: "elicitation", interactionId: "interaction-3", options: [], mode: "form" },
      { kind: "elicitation", interactionId: "interaction-4", options: [], mode: "form" },
    ],
  };
}

const CARDS: readonly LiveCard[] = [
  { kind: "permission", requestId: 7, interactionId: "interaction-1" },
  { kind: "permission", requestId: 8, interactionId: "interaction-2" },
  { kind: "elicitation", requestId: 17, interactionId: "interaction-3" },
  { kind: "elicitation", requestId: 18, interactionId: "interaction-4" },
];

function permissionAnswer(overrides: Record<string, unknown>): Record<string, unknown> {
  return { command: "chat/permission-answer", projectId: "p1", tabId, chatId: "c1", generation: 3, optionId: "allow", ...overrides };
}

function elicitationAnswer(overrides: Record<string, unknown>): Record<string, unknown> {
  return { command: "chat/elicitation-answer", projectId: "p1", tabId, chatId: "c1", generation: 3, action: "accept", content: { note: "hi" }, ...overrides };
}

describe("answer authority: paired request and interaction ownership", () => {
  it("refuses a permission answer whose requestId and interactionId name different live cards", () => {
    const mismatched = validateCommandAuthority(permissionAnswer({ requestId: 7, interactionId: "interaction-2" }), pairedFacts(CARDS), panelState());
    assert.equal(mismatched.ok, false);
    if (!mismatched.ok) assert.match(mismatched.reason, /request owner is not live/);

    const paired = validateCommandAuthority(permissionAnswer({ requestId: 7, interactionId: "interaction-1" }), pairedFacts(CARDS), panelState());
    assert.equal(paired.ok, true);
    if (paired.ok) assert.equal(paired.command.target.kind, "answer");
  });

  it("refuses an elicitation answer whose requestId and interactionId name different live cards", () => {
    const mismatched = validateCommandAuthority(elicitationAnswer({ requestId: 17, interactionId: "interaction-4" }), pairedFacts(CARDS), panelState());
    assert.equal(mismatched.ok, false);
    if (mismatched.ok === false) assert.match(mismatched.reason, /request owner is not live/);

    const paired = validateCommandAuthority(elicitationAnswer({ requestId: 17, interactionId: "interaction-3" }), pairedFacts(CARDS), panelState());
    assert.equal(paired.ok, true, JSON.stringify(paired));
  });

  it("never aliases a string request id to a numeric one", () => {
    const aliased = validateCommandAuthority(permissionAnswer({ requestId: "7", interactionId: "interaction-1" }), pairedFacts(CARDS), panelState());
    assert.equal(aliased.ok, false);
    if (aliased.ok === false) assert.match(aliased.reason, /request owner is not live/);

    const numeric = validateCommandAuthority(permissionAnswer({ requestId: 7, interactionId: "interaction-1" }), pairedFacts(CARDS), panelState());
    assert.equal(numeric.ok, true);
  });

  it("refuses an answer with a missing or non-string interaction owner", () => {
    for (const interactionId of [undefined, "", 42, { id: "interaction-1" }]) {
      const verdict = validateCommandAuthority(permissionAnswer({ requestId: 7, interactionId }), pairedFacts(CARDS), panelState());
      assert.equal(verdict.ok, false, `interactionId ${JSON.stringify(interactionId)}`);
      if (verdict.ok === false) assert.match(verdict.reason, /typed interaction owner/);
    }
    const elicitation = validateCommandAuthority(elicitationAnswer({ requestId: 17 }), pairedFacts(CARDS), panelState());
    assert.equal(elicitation.ok, false);
    if (elicitation.ok === false) assert.match(elicitation.reason, /typed interaction owner/);
  });

  it("refuses a stale generation and a settled card", () => {
    const stale = validateCommandAuthority(permissionAnswer({ requestId: 7, interactionId: "interaction-1", generation: 2 }), pairedFacts(CARDS), panelState());
    assert.equal(stale.ok, false);
    if (stale.ok === false) assert.match(stale.reason, /stale runtime generation/);

    // A settled card is simply gone from the live pending set.
    const settled = validateCommandAuthority(
      permissionAnswer({ requestId: 7, interactionId: "interaction-1" }),
      pairedFacts(CARDS.filter(card => card.interactionId !== "interaction-1" || card.requestId !== 7)),
      panelState(),
    );
    assert.equal(settled.ok, false);
    if (settled.ok === false) assert.match(settled.reason, /request owner is not live/);
  });

  it("refuses a child claim against a root card", () => {
    const childClaim = validateCommandAuthority(permissionAnswer({ requestId: 7, interactionId: "interaction-1", childId: "kid-1" }), pairedFacts(CARDS), panelState());
    assert.equal(childClaim.ok, false);
  });

  it("refuses a claim on a live child card: this surface answers root cards only", () => {
    const childCards: readonly LiveCard[] = [
      { kind: "permission", requestId: 9, interactionId: "child-interaction", childId: "kid-1" },
      { kind: "elicitation", requestId: 19, interactionId: "child-form", childId: "kid-2" },
    ];
    const permission = validateCommandAuthority(
      permissionAnswer({ requestId: 9, interactionId: "child-interaction", childId: "kid-1" }),
      pairedFacts(childCards),
      panelState(),
    );
    assert.equal(permission.ok, false);
    if (permission.ok === false) assert.match(permission.reason, /child card/);

    const elicitation = validateCommandAuthority(
      elicitationAnswer({ requestId: 19, interactionId: "child-form", childId: "kid-2" }),
      pairedFacts(childCards),
      panelState(),
    );
    assert.equal(elicitation.ok, false);
    if (elicitation.ok === false) assert.match(elicitation.reason, /child card/);
  });
});

type AggregateFixture = {
  chat: ChatAggregate;
  hooks(): ChatHooks;
};

async function aggregateFixture(): Promise<AggregateFixture> {
  const mock = createMockAgent();
  let hooks: ChatHooks | undefined;
  const spawned: SpawnedAgent = {
    child: {} as ChildProcess,
    mechanism: "posix",
    exited: new Promise<never>(() => {}),
    kill: async () => {},
    forceKill() {},
    onStderrLine() {},
    onCrash() {},
  };
  const chat = createChatAggregate({
    agentDefinition: { command: "mock", args: [] },
    cwd: "/ws",
    chatId: "chat-1",
    deps: {
      spawnAgent: () => spawned,
      createConnection: (_child, connectionHooks) => {
        hooks = connectionHooks;
        const app = client({ name: "answer-race" });
        const conn = app.connect(mock.app);
        return testV1Connection(conn);
      },
      initialize: (peer: AcpPeer) => peer.initialize(),
      isAuthIntent: isAuthRequired,
      isAuthRequired,
      log: noopLog,
      emit: () => {},
      onStateChange: () => {},
    },
  });
  await chat.start();
  return {
    chat,
    hooks() {
      if (hooks === undefined) throw new Error("no connection hooks");
      return hooks;
    },
  };
}

function aggregateFacts(chat: ChatAggregate): AuthorityFacts {
  return {
    lease: () => "active",
    tabId: () => tabId,
    boundProjectId: () => undefined,
    projectExists: (projectId: string) => projectId === "p1",
    chatExists: (projectId: string, chatId: string) => projectId === "p1" && chatId === "chat-1",
    generationOf: () => chat.connectionIdentity()?.generation,
    turnTokenOf: () => undefined,
    requestOwnerOf: (projectId: string, chatId: string, requestId: string | number, interactionId: string, childId?: string) => {
      if (projectId !== "p1" || chatId !== "chat-1") return "unknown";
      const card = chat.pendingInteractions().find(candidate =>
        (candidate.kind === "permission" || candidate.kind === "elicitation")
        && (candidate.wireRequestId ?? candidate.requestId) === requestId
        && candidate.interactionId === interactionId
        && (candidate.child?.childId ?? undefined) === childId);
      return card === undefined ? "unknown" : "live";
    },
    authRetryable: () => false,
    authFlowState: () => undefined,
  };
}

function aggregateState(chat: ChatAggregate): PanelHostState {
  const cards = chat.pendingInteractions();
  return {
    view: "show-chat",
    chatId: "chat-1",
    live: true,
    crashed: false,
    openChatIds: ["chat-1"],
    pendingCloseChatId: undefined,
    pendingForm: undefined,
    pendingRemoveAgent: undefined,
    authFlow: undefined,
    pendingInteractions: cards.map(card => card.kind === "permission"
      ? { kind: "permission" as const, interactionId: card.interactionId, options: card.options.map(option => option.optionId) }
      : { kind: "elicitation" as const, interactionId: card.interactionId, options: [], mode: card.mode }),
  };
}

function registerPermission(hooks: ChatHooks, requestId: string, wireRequestId: string | number): void {
  // The wire handler tracks the agent request first; the card resolves through
  // that exactly-once tracker entry.
  hooks.trackAgentRequest(requestId, {
    responder: { respond: () => {}, respondWithError: () => {} },
    cancelledResult: { outcome: { outcome: "cancelled" } },
    onAbort: "cancelled",
  });
  hooks.registerInteraction({
    kind: "permission",
    requestId,
    wireRequestId,
    title: "Race permission",
    toolKind: "execute",
    rawInput: "{}",
    locations: [],
    options: [
      { optionId: "allow", name: "Allow", kind: "allow_once" },
      { optionId: "reject", name: "Reject", kind: "reject_once" },
    ],
  });
}

describe("answer authority: real aggregate identity", () => {
  it("refuses a live requestId paired with a foreign interactionId", async () => {
    const fixture = await aggregateFixture();
    try {
      registerPermission(fixture.hooks(), "7", 7);
      const card = fixture.chat.pendingInteractions()[0]!;
      const generation = fixture.chat.connectionIdentity()!.generation;
      const base = { command: "chat/permission-answer", projectId: "p1", tabId, chatId: "chat-1", requestId: 7, generation, optionId: "allow" };

      const mismatched = validateCommandAuthority({ ...base, interactionId: "interaction-999" }, aggregateFacts(fixture.chat), aggregateState(fixture.chat));
      assert.equal(mismatched.ok, false);
      const paired = validateCommandAuthority({ ...base, interactionId: card.interactionId }, aggregateFacts(fixture.chat), aggregateState(fixture.chat));
      assert.equal(paired.ok, true);
    } finally {
      await fixture.chat.close();
    }
  });

  it("a reused raw request id in a new generation never inherits the old owner", async () => {
    const fixture = await aggregateFixture();
    try {
      registerPermission(fixture.hooks(), "7", 7);
      const first = fixture.chat.pendingInteractions()[0]!;
      const firstGeneration = fixture.chat.connectionIdentity()!.generation;
      const answer = (interactionId: string, generation: number) => ({
        command: "chat/permission-answer", projectId: "p1", tabId, chatId: "chat-1",
        requestId: 7, generation, interactionId, optionId: "allow",
      });

      const firstVerdict = validateCommandAuthority(answer(first.interactionId, firstGeneration), aggregateFacts(fixture.chat), aggregateState(fixture.chat));
      assert.equal(firstVerdict.ok, true, JSON.stringify(firstVerdict));
      assert.equal(fixture.chat.resolveInteraction(first.interactionId, { outcome: { outcome: "selected", optionId: "allow" } }), true);
      // Late/repeated answer for the settled card: the live owner is gone.
      const late = validateCommandAuthority(answer(first.interactionId, firstGeneration), aggregateFacts(fixture.chat), aggregateState(fixture.chat));
      assert.equal(late.ok, false);

      // A new generation re-registers the SAME raw wire id.
      await fixture.chat.reconnect();
      registerPermission(fixture.hooks(), "7", 7);
      const second = fixture.chat.pendingInteractions()[0]!;
      const secondGeneration = fixture.chat.connectionIdentity()!.generation;
      assert.notEqual(second.interactionId, first.interactionId, "host-minted interaction id is monotonic across generations");
      assert.notEqual(secondGeneration, firstGeneration);

      const inherited = validateCommandAuthority(answer(first.interactionId, secondGeneration), aggregateFacts(fixture.chat), aggregateState(fixture.chat));
      assert.equal(inherited.ok, false, "the old interaction id never inherits the reused raw id");
      const fresh = validateCommandAuthority(answer(second.interactionId, secondGeneration), aggregateFacts(fixture.chat), aggregateState(fixture.chat));
      assert.equal(fresh.ok, true, JSON.stringify(fresh));
    } finally {
      await fixture.chat.close();
    }
  });
});
