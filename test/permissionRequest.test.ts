// P (4B): the protocol-neutral `session/request_permission` tail shared by the
// v1 and v2 handlers — event reporting, tracking and settlement.

import assert from "node:assert/strict";
import type { RequestPermissionResponse } from "@agentclientprotocol/sdk/unstable";
import {
  trackPermissionRequest,
  type PermissionRequestHooks,
} from "../src/protocol/permissionRequest.js";
import {
  createRequestTracker,
  type TrackOptions,
  type TrackedRequest,
} from "../src/chat/requestTracker.js";
import type { RequestOwnerScope } from "../src/subagents/interactions.js";

type CapturedTrack = {
  requestId: string | number;
  options: TrackOptions<unknown>;
  scope: RequestOwnerScope | undefined;
};

type CapturedDismiss = { id: string | number; scope: RequestOwnerScope | undefined };

const scope: RequestOwnerScope = { idKind: "number" };

function fakeHooks() {
  const tracked: CapturedTrack[] = [];
  const dismissed: CapturedDismiss[] = [];
  const hooks: PermissionRequestHooks = {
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
  return { hooks, tracked, dismissed };
}

function pendingRequest(
  hooks: PermissionRequestHooks,
  requestId: string | number,
  resolve: (response: RequestPermissionResponse) => void,
  signal?: AbortSignal,
): void {
  trackPermissionRequest<RequestPermissionResponse>(hooks, {}, { requestId, signal, scope, resolve });
}

describe("protocol permission tail (4B)", () => {
  it("tracks under the stringified id and reports only numeric ids", () => {
    const { hooks, tracked } = fakeHooks();
    const requested: Array<number | undefined> = [];
    const events = { permissionRequested: (id: number | undefined) => requested.push(id) };
    trackPermissionRequest<RequestPermissionResponse>(hooks, events, { requestId: 5, signal: undefined, scope, resolve: () => {} });
    trackPermissionRequest<RequestPermissionResponse>(hooks, events, { requestId: "r1", signal: undefined, scope, resolve: () => {} });
    assert.deepEqual(tracked.map((entry) => entry.requestId), ["5", "r1"]);
    assert.deepEqual(tracked.map((entry) => entry.scope), [scope, scope]);
    assert.deepEqual(requested, [5, undefined]);
  });

  it("maps a response and reports responded", async () => {
    const { hooks, tracked } = fakeHooks();
    const responded: string[] = [];
    let resolved: RequestPermissionResponse | undefined;
    const pending = new Promise<RequestPermissionResponse>((resolve) => {
      trackPermissionRequest<RequestPermissionResponse>(
        hooks,
        { permissionResponded: (outcome) => responded.push(outcome) },
        {
          requestId: "r1",
          signal: undefined,
          scope,
          resolve: (response) => {
            resolved = response;
            resolve(response);
          },
        },
      );
    });
    const response: RequestPermissionResponse = { outcome: { outcome: "selected", optionId: "allow" } };
    tracked[0]!.options.responder.respond(response);
    assert.deepEqual(await pending, response);
    assert.deepEqual(resolved, response);
    assert.deepEqual(responded, ["responded"]);
  });

  it("maps a responder error to the cancelled outcome with the error attached", async () => {
    const { hooks, tracked } = fakeHooks();
    const responded: string[] = [];
    let resolved: RequestPermissionResponse | undefined;
    const pending = new Promise<RequestPermissionResponse>((resolve) => {
      trackPermissionRequest<RequestPermissionResponse>(
        hooks,
        { permissionResponded: (outcome) => responded.push(outcome) },
        {
          requestId: "r1",
          signal: undefined,
          scope,
          resolve: (response) => {
            resolved = response;
            resolve(response);
          },
        },
      );
    });
    const error = { code: -32000, message: "failed" };
    tracked[0]!.options.responder.respondWithError(error);
    assert.deepEqual(await pending, { outcome: { outcome: "cancelled" }, _err: error });
    assert.equal((resolved as RequestPermissionResponse & { _err?: unknown })._err, error);
    assert.deepEqual(responded, ["error"]);
  });

  it("settles cancelled and dismisses the card when the request aborts", async () => {
    const dismissed: CapturedDismiss[] = [];
    const tracker = createRequestTracker<RequestPermissionResponse>();
    const hooks: PermissionRequestHooks = {
      trackAgentRequest: ((requestId, options) =>
        tracker.track(requestId, options as TrackOptions<RequestPermissionResponse>)) as PermissionRequestHooks["trackAgentRequest"],
      dismissInteraction: (id, ownerScope) => dismissed.push({ id, scope: ownerScope }),
    };
    const controller = new AbortController();
    const pending = new Promise<RequestPermissionResponse>((resolve) => {
      pendingRequest(hooks, "r1", resolve, controller.signal);
    });
    controller.abort();
    assert.deepEqual(await pending, { outcome: { outcome: "cancelled" } });
    assert.deepEqual(dismissed, [{ id: "r1", scope }]);
  });
});
