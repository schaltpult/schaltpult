// CON-10: exactly-once response envelope per agent-initiated requestId.
// Cancel-race matrix: cancel-before-click, click-then-cancel, late completion,
// unknown/settled ids, teardown — plus one in-process mock round-trip.

import assert from "node:assert";
import { client, methods } from "@agentclientprotocol/sdk/unstable";
import { createRequestTracker, type Resolution } from "../src/chat/requestTracker.js";
import { createMockAgent } from "./mocks/agent.js";
import { createRecordingLog } from "./support/recordingLog.js";

type PermResponse = { outcome: { outcome: "cancelled" } };

function fakeResponder<R>() {
  const calls: ({ kind: "result"; result: R } | { kind: "error"; error: { code: number; message: string } })[] = [];
  return {
    calls,
    responder: {
      respond: (result: R) => {
        calls.push({ kind: "result", result });
      },
      respondWithError: (error: { code: number; message: string }) => {
        calls.push({ kind: "error", error });
      },
    },
  };
}

const cancelledResult: PermResponse = { outcome: { outcome: "cancelled" } };

function trackCancelled<R = PermResponse>(res: R): Resolution<R> {
  return { kind: "cancelled" };
}
void trackCancelled;

describe("createRequestTracker", () => {
  it("cancel-before-click: abort dismisses UI and responds cancelled exactly once; later click is a no-op", () => {
    const tracker = createRequestTracker<PermResponse>();
    const { calls, responder } = fakeResponder<PermResponse>();
    const ac = new AbortController();
    const dismissed: unknown[] = [];
    tracker.track("req-1", {
      responder,
      signal: ac.signal,
      onDismiss: (id) => dismissed.push(id),
      cancelledResult,
    });
    ac.abort();
    assert.deepStrictEqual(dismissed, ["req-1"], "abort dismisses the UI entry");
    assert.strictEqual(calls.length, 1, "exactly one response after abort");
    assert.deepStrictEqual(calls[0], { kind: "result", result: cancelledResult });
    const again = tracker.resolve("req-1", { kind: "result", result: { outcome: { outcome: "allow" } } as unknown as PermResponse });
    assert.strictEqual(again, false, "post-cancel click is a no-op");
    assert.strictEqual(calls.length, 1, "no second response");
  });

  it("click-then-cancel: first resolution wins, late cancel dismissal is a logged no-op", () => {
    const tracker = createRequestTracker<PermResponse>();
    const { calls, responder } = fakeResponder<PermResponse>();
    const ac = new AbortController();
    const dismissed: unknown[] = [];
    const recorded = createRecordingLog();
    const tracked = tracker.track("req-2", {
      responder,
      signal: ac.signal,
      onDismiss: (id) => dismissed.push(id),
      cancelledResult,
      log: recorded.log,
    });
    const allow: PermResponse = { outcome: { outcome: "cancelled" } };
    void allow;
    assert.strictEqual(tracked.resolveOnce({ kind: "result", result: cancelledResult }), true);
    ac.abort();
    assert.strictEqual(calls.length, 1, "still exactly one response");
    assert.strictEqual(dismissed.length, 0, "late dismissal is a no-op after settle");
    assert.strictEqual(recorded.entries.length, 0, "settlement releases the abort listener");
  });

  it("duplicate registration, duplicate resolution and unknown ids are logged at warn level", () => {
    const recorded = createRecordingLog();
    const tracker = createRequestTracker<PermResponse>(recorded.log);
    const { responder } = fakeResponder<PermResponse>();
    const tracked = tracker.track("req-w", { responder, cancelledResult });
    tracker.track("req-w", { responder, cancelledResult });
    assert.strictEqual(tracked.resolveOnce({ kind: "cancelled" }), true);
    assert.strictEqual(tracked.resolveOnce({ kind: "cancelled" }), false, "duplicate resolution is refused");
    assert.strictEqual(tracker.resolve("req-w", { kind: "cancelled" }), false, "settled id is unknown");
    assert.strictEqual(tracker.resolve("missing", { kind: "cancelled" }), false);
    assert.strictEqual(tracker.dismiss("missing-2"), false);
    assert.ok(recorded.entries.length >= 4);
    assert.ok(recorded.entries.every((entry) => entry.level === "warn"), "all requestTracker refusals are warn");
    assert.ok(recorded.entries.some((entry) => entry.line.includes("already tracked")));
    assert.ok(recorded.entries.some((entry) => entry.line.includes("already settled")));
    assert.ok(recorded.entries.some((entry) => entry.line.includes("resolve of unknown request")));
    assert.ok(recorded.entries.some((entry) => entry.line.includes("dismiss of unknown request")));
  });

  it("late completion three-way rule: cancelled default, -32800 when actually aborted, accurate result on side effect", () => {
    // (a) default onAbort: cancelled outcome
    {
      const tracker = createRequestTracker<PermResponse>();
      const { calls, responder } = fakeResponder<PermResponse>();
      const ac = new AbortController();
      tracker.track("a", { responder, signal: ac.signal, cancelledResult });
      ac.abort();
      assert.deepStrictEqual(calls[0], { kind: "result", result: cancelledResult });
    }
    // (b) actually aborted: -32800
    {
      const tracker = createRequestTracker<PermResponse>();
      const { calls, responder } = fakeResponder<PermResponse>();
      const ac = new AbortController();
      tracker.track("b", { responder, signal: ac.signal, cancelledResult, onAbort: "aborted" });
      ac.abort();
      assert.deepStrictEqual(calls[0], { kind: "error", error: { code: -32800, message: "Cancelled" } });
    }
    // (c) side effect occurred: no response on abort; the accurate late result wins
    {
      const tracker = createRequestTracker<PermResponse>();
      const { calls, responder } = fakeResponder<PermResponse>();
      const ac = new AbortController();
      const tracked = tracker.track("c", { responder, signal: ac.signal, cancelledResult, onAbort: "none" });
      ac.abort();
      assert.strictEqual(calls.length, 0, "no response on abort — awaiting accurate result");
      assert.strictEqual(tracked.resolveOnce({ kind: "result", result: cancelledResult }), true);
      assert.strictEqual(calls.length, 1);
    }
  });

  it("unknown id and already-settled id resolution attempts never emit a second response", () => {
    const tracker = createRequestTracker<PermResponse>();
    const { calls, responder } = fakeResponder<PermResponse>();
    assert.strictEqual(tracker.resolve("unknown-id", { kind: "cancelled" }), false);
    tracker.track("d", { responder, cancelledResult }).resolveOnce({ kind: "cancelled" });
    assert.strictEqual(tracker.resolve("d", { kind: "cancelled" }), false);
    assert.strictEqual(calls.length, 1);
  });

  it("teardown resolves all outstanding tracked requests as cancelled and clears the map", () => {
    const tracker = createRequestTracker<PermResponse>();
    const f1 = fakeResponder<PermResponse>();
    const f2 = fakeResponder<PermResponse>();
    tracker.track("t1", { responder: f1.responder, cancelledResult });
    tracker.track("t2", { responder: f2.responder, cancelledResult });
    const n = tracker.teardown();
    assert.strictEqual(n, 2);
    assert.strictEqual(f1.calls.length, 1);
    assert.deepStrictEqual(f1.calls[0], { kind: "result", result: cancelledResult });
    assert.strictEqual(f2.calls.length, 1);
    assert.strictEqual(tracker.resolve("t1", { kind: "cancelled" }), false, "map cleared");
    assert.strictEqual(tracker.get("t2"), undefined);
  });

  it("in-process: mock agent sends session/request_permission then cancels it; tracker responds cancelled once", async () => {
    const mock = createMockAgent();
    const tracker = createRequestTracker<PermResponse>();
    const app = client({ name: "test" }).onRequest(
      methods.client.session.requestPermission,
      (ctx) =>
        new Promise<PermResponse>((resolve) => {
          tracker.track(ctx.requestId ?? "req", {
            responder: {
              respond: (r) => resolve(r),
              respondWithError: () => resolve(cancelledResult),
            },
            signal: ctx.signal,
            cancelledResult,
          });
        }),
    );
    app.connect(mock.app);
    assert.ok(mock.connection, "agent side connected");

    const ac = new AbortController();
    const pending = mock.connection.client.request(
      methods.client.session.requestPermission,
      {
        sessionId: "s1",
        toolCall: { toolCallId: "tc1", title: "run cmd", kind: "command" },
        options: [
          { optionId: "allow", name: "Allow", kind: "allow_once" },
          { optionId: "reject", name: "Reject", kind: "reject_once" },
        ],
      },
      { cancellationSignal: ac.signal },
    );
    // Give the request time to reach the client handler, then cancel it.
    await new Promise((r) => setTimeout(r, 50));
    ac.abort();
    const response = (await pending) as PermResponse;
    assert.deepStrictEqual(response, cancelledResult);
  });
});
