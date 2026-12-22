// End-to-end tracer: real child process → spawn → transport → initialize →
// session round-trip → session/update reaching a subscribed callback.

import assert from "node:assert";
import {
  client,
  methods,
  type NewSessionResponse,
  type PromptResponse,
  type SessionUpdate,
} from "@agentclientprotocol/sdk/unstable";
import { spawnAgent } from "../src/connection/spawn.js";
import { connectTransport, type TrafficDirection } from "../src/connection/transport.js";
import { initializeConnection } from "../src/connection/connection.js";
import { TEST_CLIENT_VERSION } from "./support/testInitialize.js";

const CHILD_MOCK = "dist-test/test/child-mock.js";

function spawnAcpChild() {
  return spawnAgent(
    { command: process.execPath, args: [CHILD_MOCK] },
    process.cwd(),
    { baseEnv: { ...process.env, MOCK_SCRIPT: "acp" } },
  );
}

describe("tracer e2e (real child process)", () => {
  it("spawns, initializes, runs a prompt turn, and delivers session/update", async function () {
    this.timeout(15000);
    const spawned = spawnAcpChild();
    try {
      const frames: string[] = [];
      const stream = connectTransport(spawned.child, (_dir, frame) => frames.push(frame));

      const updates: SessionUpdate[] = [];
      const app = client({ name: "vscode-schaltpult" }).onNotification(
        methods.client.session.update,
        (ctx) => {
          updates.push(ctx.params.update);
        },
      );
      const conn = app.connect(stream);

      const logLines: string[] = [];
      const init = await initializeConnection(conn, { logLine: (l) => logLines.push(l) }, TEST_CLIENT_VERSION);
      assert.strictEqual(init.protocolVersion, 1);
      assert.strictEqual(init.agentInfo?.name, "child-mock");
      assert.deepStrictEqual(logLines, ["child-mock 0"]);

      const session = (await conn.agent.request(methods.agent.session.new, {
        cwd: process.cwd(),
      })) as NewSessionResponse;
      assert.strictEqual(session.sessionId, "mock-session");

      const prompt = (await conn.agent.request(methods.agent.session.prompt, {
        sessionId: session.sessionId,
        prompt: [{ type: "text", text: "hello" }],
      })) as PromptResponse;
      assert.strictEqual(prompt.stopReason, "end_turn");

      // The update is sent before the prompt response; allow a tick for routing.
      for (let i = 0; i < 50 && updates.length === 0; i++) {
        await new Promise((r) => setTimeout(r, 10));
      }
      assert.strictEqual(updates.length, 1);
      assert.strictEqual(updates[0].sessionUpdate, "agent_message_chunk");
      assert.ok(frames.some((f) => f.includes("session/update")), "traffic tap saw the update frame");

      conn.close();
    } finally {
      await spawned.kill();
    }
  });
});

// --- CON-07 under parallel chats: verification only — the Phase 1 tap is
// not modified (CONTEXT carried-forward). -----------------------------------

type TapSink = { entries: { direction: TrafficDirection; frame: string }[]; enabled: boolean };

async function waitPidGone(pid: number, ms = 5000): Promise<void> {
  const deadline = Date.now() + ms;
  for (;;) {
    try {
      process.kill(pid, 0);
    } catch (error) {
      // EPERM means the pid is owned by someone else — it is still alive.
      if ((error as NodeJS.ErrnoException).code === "ESRCH") return;
    }
    if (Date.now() >= deadline) throw new Error(`child pid ${pid} is still alive after ${ms} ms`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

function sinkTap(sink: TapSink) {
  return (direction: TrafficDirection, frame: string): void => {
    if (!sink.enabled) return; // the enablement gate applies per frame, per chat
    sink.entries.push({ direction, frame });
  };
}

async function runChat(
  tag: string,
  sink: TapSink,
  opts: { env?: Record<string, string>; pids?: number[] } = {},
): Promise<{ spawned: ReturnType<typeof spawnAcpChild>; wire: string[] }> {
  let spawned: ReturnType<typeof spawnAcpChild> | undefined;
  try {
    spawned = spawnAgent(
      { command: process.execPath, args: [CHILD_MOCK] },
      process.cwd(),
      {
        baseEnv: {
          ...process.env,
          MOCK_SCRIPT: "acp",
          MOCK_SESSION_ID: `sess-${tag}`,
          MOCK_TAG: tag,
          MOCK_STREAM_CHUNKS: "3",
          ...opts.env,
        },
      },
    );
    if (spawned.child.pid !== undefined) opts.pids?.push(spawned.child.pid);
    const wire: string[] = [];
    const stream = connectTransport(spawned.child, (dir, frame) => {
      wire.push(frame);
      sinkTap(sink)(dir, frame);
    });
    const app = client({ name: `tap-${tag}` }).onNotification(methods.client.session.update, () => {});
    const conn = app.connect(stream);
    await initializeConnection(conn, { logLine: () => {} }, TEST_CLIENT_VERSION);
    await conn.agent.request(methods.agent.session.new, { cwd: process.cwd() });
    await conn.agent.request(methods.agent.session.prompt, {
      sessionId: `sess-${tag}`,
      prompt: [{ type: "text", text: "hello" }],
    });
    conn.close();
    return { spawned, wire };
  } catch (error) {
    // A chat that never reached the caller cannot be killed by the test's
    // finally — retire the child here and rethrow the original error.
    await spawned?.kill().catch(() => {});
    throw error;
  }
}

describe("traffic tap under parallel chats (CON-07, verification only)", () => {
  it("logs every frame of BOTH chats with direction tags, attributable per chat; off appends nothing further", async function () {
    this.timeout(20000);
    const sink: TapSink = { entries: [], enabled: true };
    let a: Awaited<ReturnType<typeof runChat>> | undefined;
    let b: Awaited<ReturnType<typeof runChat>> | undefined;
    let c: Awaited<ReturnType<typeof runChat>> | undefined;
    let d: Awaited<ReturnType<typeof runChat>> | undefined;
    try {
      a = await runChat("alpha", sink);
      b = await runChat("beta", sink);
      // Every wire frame of both chats passed the tap.
      const tapped = sink.entries.map((e) => e.frame);
      for (const frame of [...a.wire, ...b.wire]) {
        assert.ok(tapped.includes(frame), `frame missing from tap: ${frame.slice(0, 60)}`);
      }
      // Both direction tags present on every entry.
      const directions = new Set(sink.entries.map((e) => e.direction));
      assert.ok(directions.has("client->agent") && directions.has("agent->client"), "both direction tags appear");
      assert.ok(sink.entries.every((e) => e.direction === "client->agent" || e.direction === "agent->client"));
      // Attributability (T-2-18): each chat's frames carry its own session id.
      const alphaFrames = sink.entries.filter((e) => e.frame.includes("sess-alpha"));
      const betaFrames = sink.entries.filter((e) => e.frame.includes("sess-beta"));
      assert.ok(alphaFrames.length > 0 && betaFrames.length > 0, "both chats are attributable in the tap");
      assert.ok(alphaFrames.some((e) => e.direction === "agent->client" && e.frame.includes("session/update")));
      assert.ok(betaFrames.some((e) => e.direction === "agent->client" && e.frame.includes("session/update")));
      // Classification: request/response/notification shapes are distinguishable.
      const json = sink.entries.map((e) => JSON.parse(e.frame) as { id?: number; method?: string; result?: unknown });
      assert.ok(json.some((f) => f.method !== undefined && f.id !== undefined), "requests classified");
      assert.ok(json.some((f) => f.method !== undefined && f.id === undefined), "notifications classified");
      assert.ok(json.some((f) => f.result !== undefined), "responses classified");

      // T-2-17: toggling off mid-stream appends nothing from ANY live chat.
      const before = sink.entries.length;
      sink.enabled = false;
      try {
        c = await runChat("gamma", sink);
        assert.ok(c.wire.length > 0, "gamma did stream on the wire");
        assert.strictEqual(sink.entries.length, before, "disabled tap appends nothing from any chat");
        sink.enabled = true;
        d = await runChat("delta", sink);
        assert.ok(
          sink.entries.slice(before).some((e) => e.frame.includes("sess-delta")),
          "re-enabled tap sees frames again",
        );
      } finally {
        await c?.spawned.kill();
        await d?.spawned.kill();
      }
    } finally {
      await d?.spawned.kill();
      await c?.spawned.kill();
      await b?.spawned.kill();
      await a?.spawned.kill();
    }
  });

  it("a handshake failure kills the child it spawned and rethrows", async function () {
    this.timeout(20000);
    const sink: TapSink = { entries: [], enabled: true };
    const pids: number[] = [];
    await assert.rejects(
      runChat("broken", sink, { pids, env: { MOCK_AUTH: "agent:login" } }),
      /Authentication required/,
    );
    assert.strictEqual(pids.length, 1, "the failing chat recorded its child pid");
    await waitPidGone(pids[0]);
  });

  it("a failure after the first chat kills every chat created so far", async function () {
    this.timeout(20000);
    const sink: TapSink = { entries: [], enabled: true };
    const pids: number[] = [];
    let a: Awaited<ReturnType<typeof runChat>> | undefined;
    try {
      a = await runChat("alpha", sink, { pids });
      await assert.rejects(
        runChat("beta", sink, { pids, env: { MOCK_AUTH: "agent:login" } }),
        /Authentication required/,
      );
    } finally {
      await a?.spawned.kill();
    }
    assert.strictEqual(pids.length, 2, "both chats recorded their child pid");
    for (const pid of pids) await waitPidGone(pid);
  });
});
