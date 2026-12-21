// P (4B): the protocol-neutral `elicitation/create` tail — payload parsing,
// card registration and request tracking shared by the v1 and v2 handlers.

import assert from "node:assert/strict";
import type { RegisterPendingInteraction } from "../src/connection/agentRequestTypes.js";
import {
  createElicitationRequest,
  type ElicitationRequest,
  type ElicitationRequestHooks,
} from "../src/protocol/elicitationRequest.js";
import {
  createRequestTracker,
  type TrackOptions,
  type TrackedRequest,
} from "../src/chat/requestTracker.js";
import type { RequestOwnerScope } from "../src/subagents/interactions.js";

type ElicitationCard = Extract<RegisterPendingInteraction, { kind: "elicitation" }>;

type CapturedTrack = {
  requestId: string | number;
  options: TrackOptions<unknown>;
  scope: RequestOwnerScope | undefined;
};

type CapturedDismiss = { id: string | number; scope: RequestOwnerScope | undefined };

const scope: RequestOwnerScope = { idKind: "string" };

function request(overrides: Partial<ElicitationRequest> = {}): ElicitationRequest {
  return {
    mode: "form",
    message: "Provide details",
    params: {},
    requestId: "request-1",
    signal: undefined,
    scope,
    child: undefined,
    ...overrides,
  };
}

function fakeHooks(onRegister?: (card: RegisterPendingInteraction) => void) {
  const cards: RegisterPendingInteraction[] = [];
  const tracked: CapturedTrack[] = [];
  const dismissed: CapturedDismiss[] = [];
  const hooks: ElicitationRequestHooks = {
    registerInteraction(card) {
      if (onRegister) onRegister(card);
      else cards.push(card);
    },
    trackAgentRequest<R>(
      requestId: string | number,
      options: TrackOptions<R>,
      ownerScope?: RequestOwnerScope,
    ): TrackedRequest<R> {
      tracked.push({ requestId, options: options as TrackOptions<unknown>, scope: ownerScope });
      return { requestId, settled: false, resolveOnce: () => false };
    },
    dismissInteraction(id, ownerScope) {
      dismissed.push({ id, scope: ownerScope });
    },
  };
  return { hooks, cards, tracked, dismissed };
}

function cardOf(cards: RegisterPendingInteraction[]): ElicitationCard {
  const [card] = cards;
  assert.ok(card !== undefined && card.kind === "elicitation", "a card was registered");
  return card;
}

describe("protocol elicitation tail (4B)", () => {
  const modeCases: Array<{
    title: string;
    overrides: Partial<ElicitationRequest>;
    check(card: ElicitationCard): void;
  }> = [
    {
      title: "form mode with a schema",
      overrides: {
        params: {
          requestedSchema: {
            type: "object",
            properties: { name: { type: "string" }, count: { type: "integer" } },
            required: ["name"],
          },
        },
      },
      check(card) {
        assert.deepEqual(
          card.fields?.map((field) => [field.name, field.control]),
          [["name", "text"], ["count", "number"]],
        );
        assert.deepEqual(card.required, ["name"]);
        assert.deepEqual(card.unsupportedRequired, []);
        assert.equal("unconstructable" in card, false);
        assert.equal("url" in card, false);
      },
    },
    {
      title: "url mode with a precomputed view",
      overrides: {
        mode: "url",
        params: { url: "http://user@example.com/path", elicitationId: "e-1" },
      },
      check(card) {
        assert.equal(card.url, "http://user@example.com/path");
        assert.equal(card.urlHost, "example.com");
        assert.equal(card.urlOpenable, true);
        assert.deepEqual(card.urlWarnings, ["non-https", "userinfo"]);
        assert.equal(card.elicitationId, "e-1");
        assert.equal("fields" in card, false);
      },
    },
    {
      title: "an unknown mode string without mode-specific parsing",
      overrides: {
        mode: "custom",
        params: {
          requestedSchema: { properties: { name: { type: "string" } } },
          url: "https://example.com/",
        },
      },
      check(card) {
        assert.equal(card.mode, "custom");
        assert.equal("fields" in card, false);
        assert.equal("url" in card, false);
      },
    },
  ];

  for (const testCase of modeCases) {
    it(`registers ${testCase.title}`, async () => {
      const { hooks, cards, tracked } = fakeHooks();
      const pending = createElicitationRequest(hooks, request(testCase.overrides));
      const card = cardOf(cards);
      assert.equal(card.kind, "elicitation");
      assert.equal(card.mode, testCase.overrides.mode ?? "form");
      assert.equal(card.message, "Provide details");
      assert.equal(card.requestId, "request-1");
      assert.equal(card.wireRequestId, "request-1");
      testCase.check(card);
      assert.equal(tracked.length, 1);
      tracked[0]!.options.responder.respond({ action: "accept" });
      assert.deepEqual(await pending, { action: "accept" });
    });
  }

  it("carries the parser's unconstructable reason", () => {
    const { hooks, cards } = fakeHooks();
    createElicitationRequest(hooks, request({
      params: { requestedSchema: { type: "object", properties: { weird: { type: "mystery" } } } },
    }));
    assert.equal(cardOf(cards).unconstructable, "no-renderable-fields");
  });

  it("resolves cancel without tracking when card registration throws", async () => {
    const { hooks, tracked } = fakeHooks(() => { throw new Error("unconstructable"); });
    assert.deepEqual(await createElicitationRequest(hooks, request()), { action: "cancel" });
    assert.equal(tracked.length, 0);
  });

  it("truncates elicitationId to 256 characters", () => {
    const { hooks, cards } = fakeHooks();
    const long = "x".repeat(300);
    createElicitationRequest(hooks, request({
      mode: "url",
      params: { url: "https://example.com/", elicitationId: long },
    }));
    assert.equal(cardOf(cards).elicitationId, long.slice(0, 256));
  });

  it("carries a resolved child identity and the numeric wire id", () => {
    const { hooks, cards } = fakeHooks();
    const child = { childId: "c1", childSessionId: "s1", idKind: "number" as const };
    createElicitationRequest(hooks, request({ requestId: 7, child }));
    const card = cardOf(cards);
    assert.deepEqual(card.child, child);
    assert.equal(card.requestId, "7");
    assert.equal(card.wireRequestId, 7);
  });

  it("omits the child key for a root-owned request", () => {
    const { hooks, cards } = fakeHooks();
    createElicitationRequest(hooks, request());
    assert.equal("child" in cardOf(cards), false);
  });

  it("answers a responder error as cancel", async () => {
    const { hooks, tracked } = fakeHooks();
    const pending = createElicitationRequest(hooks, request());
    tracked[0]!.options.responder.respondWithError({ code: -32000, message: "failed" });
    assert.deepEqual(await pending, { action: "cancel" });
  });

  it("settles cancelled and dismisses the card when the request aborts", async () => {
    const cards: RegisterPendingInteraction[] = [];
    const dismissed: CapturedDismiss[] = [];
    const tracker = createRequestTracker<{ action: string }>();
    const hooks: ElicitationRequestHooks = {
      registerInteraction: (card) => cards.push(card),
      trackAgentRequest: ((requestId, options) =>
        tracker.track(requestId, options as TrackOptions<{ action: string }>)) as ElicitationRequestHooks["trackAgentRequest"],
      dismissInteraction: (id, ownerScope) => dismissed.push({ id, scope: ownerScope }),
    };
    const controller = new AbortController();
    const pending = createElicitationRequest(hooks, request({ signal: controller.signal }));
    controller.abort();
    assert.deepEqual(await pending, { action: "cancel" });
    assert.deepEqual(dismissed, [{ id: "request-1", scope }]);
  });
});
