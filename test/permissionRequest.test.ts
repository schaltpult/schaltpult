// P (4B): the protocol-neutral `session/request_permission` tail shared by the
// v1 and v2 handlers — event reporting, tracking and settlement.

import assert from "node:assert/strict";
import type { RequestPermissionResponse } from "@agentclientprotocol/sdk/unstable";
import {
  openPermissionRequest,
  type PermissionRequest,
  type PermissionRequestHooks,
} from "../src/protocol/permissionRequest.js";
import {
  createRequestTracker,
  type TrackedRequest,
} from "../src/chat/requestTracker.js";
import type { OpenRequestOptions } from "../src/connection/agentRequestTypes.js";
import type { RequestOwnerScope } from "../src/subagents/interactions.js";

type CapturedOpen = {
  requestId: string | number;
  options: OpenRequestOptions<unknown>;
  scope: RequestOwnerScope | undefined;
};

const scope: RequestOwnerScope = { idKind: "number" };

const card = (): ReturnType<PermissionRequest<unknown>["card"]> =>
  ({ title: "Run", toolKind: "execute", rawInput: "", locations: [], options: [] });

function fakeHooks() {
  const opened: CapturedOpen[] = [];
  const hooks: PermissionRequestHooks = {
    openRequest<R>(requestId: string | number, options: OpenRequestOptions<R>, ownerScope?: RequestOwnerScope): TrackedRequest<R> {
      opened.push({ requestId, options: options as OpenRequestOptions<unknown>, scope: ownerScope });
      return { requestId, settled: false, resolveOnce: () => false };
    },
  };
  return { hooks, opened };
}

function pendingRequest(
  hooks: PermissionRequestHooks,
  requestId: string | number,
  resolve: (response: RequestPermissionResponse) => void,
  signal?: AbortSignal,
): void {
  openPermissionRequest<RequestPermissionResponse>(hooks, {}, { card, requestId, signal, scope, resolve });
}

describe("protocol permission tail (4B)", () => {
  it("opens under the stringified id and reports only numeric ids", () => {
    const { hooks, opened } = fakeHooks();
    const requested: Array<number | undefined> = [];
    const events = { permissionRequested: (id: number | undefined) => requested.push(id) };
    openPermissionRequest<RequestPermissionResponse>(hooks, events, { card, requestId: 5, signal: undefined, scope, resolve: () => {} });
    openPermissionRequest<RequestPermissionResponse>(hooks, events, { card, requestId: "r1", signal: undefined, scope, resolve: () => {} });
    assert.deepEqual(opened.map((entry) => entry.requestId), ["5", "r1"]);
    assert.deepEqual(opened.map((entry) => entry.scope), [scope, scope]);
    assert.deepEqual(requested, [5, undefined]);
  });

  it("maps a response and reports responded", async () => {
    const { hooks, opened } = fakeHooks();
    const responded: string[] = [];
    let resolved: RequestPermissionResponse | undefined;
    const pending = new Promise<RequestPermissionResponse>((resolve) => {
      openPermissionRequest<RequestPermissionResponse>(
        hooks,
        { permissionResponded: (outcome) => responded.push(outcome) },
        {
          card,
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
    opened[0]!.options.responder.respond(response);
    assert.deepEqual(await pending, response);
    assert.deepEqual(resolved, response);
    assert.deepEqual(responded, ["responded"]);
  });

  it("maps a responder error to the cancelled outcome with the error attached", async () => {
    const { hooks, opened } = fakeHooks();
    const responded: string[] = [];
    let resolved: RequestPermissionResponse | undefined;
    const pending = new Promise<RequestPermissionResponse>((resolve) => {
      openPermissionRequest<RequestPermissionResponse>(
        hooks,
        { permissionResponded: (outcome) => responded.push(outcome) },
        {
          card,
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
    opened[0]!.options.responder.respondWithError(error);
    assert.deepEqual(await pending, { outcome: { outcome: "cancelled" }, _err: error });
    assert.equal((resolved as RequestPermissionResponse & { _err?: unknown })._err, error);
    assert.deepEqual(responded, ["error"]);
  });

  it("settles cancelled when the request aborts, under its owner's scope", async () => {
    const scopes: unknown[] = [];
    const tracker = createRequestTracker<unknown>();
    const hooks: PermissionRequestHooks = {
      openRequest: <R>(requestId: string | number, options: OpenRequestOptions<R>, ownerScope?: RequestOwnerScope) => {
        scopes.push(ownerScope);
        return tracker.track(requestId, options as OpenRequestOptions<unknown>) as TrackedRequest<R>;
      },
    };
    const controller = new AbortController();
    const pending = new Promise<RequestPermissionResponse>((resolve) => {
      pendingRequest(hooks, "r1", resolve, controller.signal);
    });
    controller.abort();
    assert.deepEqual(await pending, { outcome: { outcome: "cancelled" } });
    assert.deepEqual(scopes, [scope]);
  });
});
