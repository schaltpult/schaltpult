// The web app frame router must log a handler exception before closing the socket.
import assert from "node:assert/strict";
import { createFrameRouter, type FrameRouterCtx } from "../src/webapp/frameRouter.js";

describe("webapp frame router handler failures", () => {
  it("logs the handler exception before closing the socket", () => {
    let closed = false;
    const ws = { close() { closed = true; } } as unknown as WebSocket;
    const ctx = {
      tabLifecycle: { handleSessionStatus: () => { throw new Error("handler boom"); } },
    } as unknown as FrameRouterCtx;
    const router = createFrameRouter(ctx);
    const calls: unknown[][] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => { calls.push(args); };
    try {
      router.route(ws, JSON.stringify({ t: "session/status" }));
    } finally {
      console.error = original;
    }
    assert.equal(closed, true, "the socket closes");
    const text = calls.map((args) => args.map(String).join(" ")).join("\n");
    assert.match(text, /frameRouter/);
    assert.match(text, /handler boom/);
  });
});
