// Which open requests end with the work that asked them.

import assert from "node:assert/strict";
import { createAbandonedRequests } from "../src/chat/abandonedRequests.js";
import type { PendingInteraction } from "../src/wire/interactionTypes.js";

const card = (interactionId: string, more: Record<string, unknown> = {}): PendingInteraction =>
  ({ kind: "permission", interactionId, ...more }) as unknown as PendingInteraction;

describe("abandoned requests", () => {
  for (const scope of [undefined, "kid"]) {
    const start = () => {
      const requests = createAbandonedRequests();
      requests.state(scope, "running");
      return requests;
    };
    const who = scope === undefined ? "root" : "subagent";

    it(`${who}: ends the one request it was blocked on, whichever came first`, () => {
      const after = start();
      after.opened(card("a"), scope);
      after.state(scope, "requires_action");
      assert.deepEqual(after.state(scope, "idle"), ["a"]);
      assert.deepEqual(after.state(scope, "idle"), []);
      const before = start();
      before.state(scope, "requires_action");
      before.opened(card("a"), scope);
      assert.deepEqual(before.state(scope, "idle"), ["a"]);
    });

    it(`${who}: leaves a request that background work can still wait for`, () => {
      const neverBlocked = start();
      neverBlocked.opened(card("a"), scope);
      assert.deepEqual(neverBlocked.state(scope, "idle"), []);

      const ranOn = start();
      ranOn.opened(card("a"), scope);
      ranOn.state(scope, "requires_action");
      ranOn.state(scope, "running");
      assert.deepEqual(ranOn.state(scope, "idle"), []);

      const whileIdle = start();
      whileIdle.state(scope, "idle");
      whileIdle.opened(card("a"), scope);
      whileIdle.state(scope, "running");
      whileIdle.state(scope, "requires_action");
      assert.deepEqual(whileIdle.state(scope, "idle"), []);
    });

    it(`${who}: leaves requests when it is not certain which one is meant`, () => {
      const two = start();
      two.opened(card("a"), scope);
      two.opened(card("b"), scope);
      two.state(scope, "requires_action");
      assert.deepEqual(two.state(scope, "idle"), []);

      const answered = start();
      answered.opened(card("a"), scope);
      answered.opened(card("b"), scope);
      answered.state(scope, "requires_action");
      answered.closed(card("a"), scope);
      assert.deepEqual(answered.state(scope, "idle"), []);
    });

    it(`${who}: a website to open is not part of the work`, () => {
      const requests = start();
      requests.opened(card("a", { kind: "elicitation", mode: "url" }), scope);
      requests.state(scope, "requires_action");
      assert.deepEqual(requests.state(scope, "idle"), []);
    });
  }

  it("a turn ends all it asked, but not what a subagent or the time before asked", () => {
    const requests = createAbandonedRequests();
    requests.opened(card("early"), undefined);
    requests.turn(true);
    requests.opened(card("a"), undefined);
    requests.opened(card("b"), undefined);
    requests.opened(card("kid"), "kid");
    requests.opened(card("site", { kind: "elicitation", mode: "url" }), undefined);
    assert.deepEqual(requests.turn(false), ["a", "b"]);
  });
});
