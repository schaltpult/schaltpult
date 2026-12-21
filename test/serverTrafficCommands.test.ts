// 45-01 (LOG-03/T-45-02): traffic commands over the real view channel. An
// unbound read is legal, a foreign/unknown claim is answered (not dropped),
// enable requires an explicit acknowledgment, and a real chat connection taps
// its frames into its own project's ring only.

import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startIsolatedStandalone } from "./support/isolatedServer.js";
import { createWaitForMarker, createMarkerReader } from "./support/serverWaits.js";
import { connectClient, type Frame, type WsClient } from "./support/wsClient.js";
import { selectProjectId } from "./support/standaloneApi.js";
import { waitForChatReady } from "./support/standaloneApi.js";
import { delay } from "./support/ticks.js";
import { SMOKE_AGENT } from "./support/smokeAgents.js";

// 45 AM-10 extension: launch-preview sentinels. None may reach traffic lines,
// diagnostics summaries or the report — only the child process may see them.
const ARGV_SENTINEL = "ARGV_SENTINEL_45_TRAFFIC";
const ENV_SENTINEL = "ENV_SENTINEL_45_TRAFFIC";


async function commandServer() {
  let markerPath = "";
  const runtime = await startIsolatedStandalone({
    port: 0,
    config: ({ root }) => ({ kind: "path", path: join(root, "agents.json") }),
    prepare: async ({ root }) => {
      markerPath = join(root, "smoke-marker.log");
      await writeFile(join(root, "agents.json"), JSON.stringify({
        smoke: {
          command: process.execPath,
          args: [SMOKE_AGENT, "--phase45-argv", ARGV_SENTINEL],
          displayName: "Smoke Agent",
          env: { SMOKE_MARKER: markerPath, PHASE45_ENV: ENV_SENTINEL },
        },
      }));
    },
  });
  try {
    const origin = new URL(runtime.url).origin;
    const session = await fetch(`${origin}/api/session`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ token: new URL(runtime.url).hash.slice(1) }),
    });
    assert.equal(session.status, 200);
    const cookie = session.headers.get("set-cookie")!.split(";")[0];
    const select = (directory: string): Promise<string> => selectProjectId(origin, cookie, directory);
    const markerLines = createMarkerReader(markerPath);
    const waitForMarker = createWaitForMarker(markerLines, 5_000);
    return { origin, cookie, select, waitForMarker, dispose: runtime.dispose, markerPath };
  } catch (error) {
    await runtime.dispose().catch(() => {});
    throw error;
  }
}

async function bindProject(client: WsClient, projectId: string): Promise<void> {
  const from = client.frames.length;
  client.send({ command: "diagnostics/read", projectId });
  await client.waitFor(frame => frame.t === "diagnostics" && frame.projectId === projectId && frame.refused === undefined, "bound diagnostics read");
  assert.ok(client.frames.length >= from);
}

/** The next `t: "traffic"` frame produced after the command is sent. */
async function trafficCommand(client: WsClient, message: Record<string, unknown>, label: string, timeoutMs = 5_000): Promise<Frame> {
  const from = client.frames.length;
  client.send(message);
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const found = client.frames.slice(from).find(frame => frame.t === "traffic");
    if (found !== undefined) return found;
    await delay(10);
  }
  throw new Error(`timed out waiting for ${label}`);
}

async function readTrafficUntil(
  client: WsClient,
  projectId: string,
  predicate: (frame: Frame) => boolean,
  label: string,
  timeoutMs = 5_000,
): Promise<Frame> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const frame = await trafficCommand(client, { command: "traffic/read", projectId }, label);
    if (predicate(frame)) return frame;
    await delay(25);
  }
  throw new Error(`timed out waiting for ${label}`);
}

describe("traffic commands (45-01)", () => {
  it("answers an unbound read and refuses a foreign or unknown claim explicitly", async function () {
    this.timeout(20_000);
    const server = await commandServer();
    try {
      const dirA = await realpath(await mkdtemp(join(tmpdir(), "acp-traffic-fence-a-")));
      const dirB = await realpath(await mkdtemp(join(tmpdir(), "acp-traffic-fence-b-")));
      const projectA = await server.select(dirA);
      const projectB = await server.select(dirB);
      const client = await connectClient(server.origin, server.cookie, { timeoutMs: 10_000 });
      const unbound = await connectClient(server.origin, server.cookie, { timeoutMs: 10_000 });
      try {
        // A connection with no project claim is legal and says capture is off.
        const from = unbound.frames.length;
        unbound.send({ command: "traffic/read" });
        const open = await unbound.waitFor(frame => frame.t === "traffic", "unbound traffic read");
        assert.deepEqual(open, { t: "traffic", projectId: null, enabled: false, lines: [], dropped: 0, bound: false });
        assert.equal(unbound.frames.slice(from).filter(frame => frame.t === "traffic").length, 1);

        await bindProject(client, projectA);
        // A forged/unknown project claim is answered with one refusal frame.
        const unknown = client.frames.length;
        client.send({ command: "traffic/read", projectId: "not-a-project" });
        const refused = await client.waitFor(frame => frame.t === "traffic", "unknown traffic refusal");
        assert.equal(refused.refused, true);
        assert.equal(refused.bound, false);
        assert.equal(refused.projectId, null);
        assert.deepEqual(refused.lines, []);
        assert.equal(client.frames.slice(unknown).filter(frame => frame.t === "traffic").length, 1, "not a dropped command");

        // A foreign read is answered with the refused shape, never B's lines.
        const foreignRead = client.frames.length;
        client.send({ command: "traffic/read", projectId: projectB });
        await delay(200);
        const foreignFrames = client.frames.slice(foreignRead).filter(frame => frame.t === "traffic");
        assert.equal(foreignFrames.length, 1, "not a dropped command");
        assert.equal(foreignFrames[0].refused, true);
        assert.equal(foreignFrames[0].projectId, null);
        assert.deepEqual(foreignFrames[0].lines, []);

        // Foreign mutating commands are refused before any ring is touched.
        const before = client.frames.length;
        client.send({ command: "traffic/enable", projectId: projectB, acknowledge: true });
        client.send({ command: "traffic/disable", projectId: projectB });
        client.send({ command: "traffic/clear", projectId: projectB });
        await delay(200);
        assert.equal(client.frames.slice(before).filter(frame => frame.t === "traffic").length, 0);
      } finally {
        client.ws.terminate();
        unbound.ws.terminate();
      }
    } finally {
      await server.dispose();
    }
  });

  it("requires an explicit acknowledge before enabling", async function () {
    this.timeout(20_000);
    const server = await commandServer();
    try {
      const dir = await realpath(await mkdtemp(join(tmpdir(), "acp-traffic-ack-")));
      const projectId = await server.select(dir);
      const client = await connectClient(server.origin, server.cookie, { timeoutMs: 10_000 });
      try {
        await bindProject(client, projectId);
        const before = client.frames.length;
        client.send({ command: "traffic/enable", projectId });
        await delay(200);
        assert.equal(client.frames.slice(before).filter(frame => frame.t === "traffic").length, 0, "unacknowledged enable is refused");

        const enabled = await trafficCommand(client, { command: "traffic/enable", projectId, acknowledge: true }, "acknowledged enable");
        assert.equal(enabled.enabled, true);
        assert.equal(enabled.bound, true);

        const read = await trafficCommand(client, { command: "traffic/read", projectId }, "own read");
        assert.equal(read.enabled, true);
        assert.equal(read.bound, true);
        assert.equal(read.refused, undefined);

        const disabled = await trafficCommand(client, { command: "traffic/disable", projectId }, "disable");
        assert.equal(disabled.enabled, false);
        assert.equal(disabled.bound, true);

        const cleared = await trafficCommand(client, { command: "traffic/clear", projectId }, "clear");
        assert.deepEqual(cleared.lines, []);
        assert.equal(cleared.enabled, false);
        assert.equal(cleared.bound, true);
      } finally {
        client.ws.terminate();
      }
    } finally {
      await server.dispose();
    }
  });

  it("taps a real chat's frames into its own project ring, and disable stops capture mid-stream", async function () {
    this.timeout(40_000);
    const server = await commandServer();
    try {
      const dir = await realpath(await mkdtemp(join(tmpdir(), "acp-traffic-chat-")));
      const projectId = await server.select(dir);
      const client = await connectClient(server.origin, server.cookie, { timeoutMs: 10_000 });
      try {
        // Start a real chat. Frames before enable are not captured.
        client.send({ command: "welcome/click", projectId, name: "smoke" });
        const consent = await client.waitFor(frame => frame.t === "view" && frame.view === "consent", "consent card");
        client.send({ command: "consent/accept", projectId, chatId: consent.chatId });
        const chat = await client.waitFor(frame => frame.t === "view" && frame.view === "show-chat", "show-chat");
        const chatId = chat.chatId as string;
        await waitForChatReady(client, projectId);

        const off = await trafficCommand(client, { command: "traffic/read", projectId }, "off read");
        assert.equal(off.enabled, false);
        assert.deepEqual(off.lines, [], "no frame is captured while capture is off");

        // WR-02: a bound connection that omits the claim reads its own ring.
        const implicitOwn = await trafficCommand(client, { command: "traffic/read" }, "bound no-claim read");
        assert.equal(implicitOwn.projectId, projectId);
        assert.equal(implicitOwn.bound, true);
        assert.equal(implicitOwn.refused, undefined);

        const enabled = await trafficCommand(client, { command: "traffic/enable", projectId, acknowledge: true }, "enabled");
        assert.equal(enabled.enabled, true);

        client.send({ command: "chat/draft", projectId, chatId, text: "traffic-one" });
        client.send({ command: "chat/send", projectId, chatId, text: "traffic-one" });
        await server.waitForMarker(lines => lines.some(line => line === "prompt-done"), "first turn settled");
        await delay(100);

        const captured = await readTrafficUntil(client, projectId, frame => (frame.lines as unknown[]).length > 0, "captured lines");
        const lines = captured.lines as Array<Record<string, unknown>>;
        assert.ok(lines.length > 0);
        const first = lines[0];
        assert.equal(first.connection, "chat");
        assert.equal(first.chatId, chatId);
        assert.equal(typeof first.generation, "number");
        assert.ok(String(first.text).startsWith(`[chat=${chatId} generation=${first.generation}] `), String(first.text).slice(0, 80));
        assert.ok(["request", "response", "notification", "raw"].includes(String(first.class)));
        assert.ok(["client->agent", "agent->client"].includes(String(first.direction)));

        // Disable mid-stream: the transport keeps running but appends nothing.
        const disabled = await trafficCommand(client, { command: "traffic/disable", projectId }, "disabled");
        assert.equal(disabled.enabled, false);
        const baseline = await trafficCommand(client, { command: "traffic/read", projectId }, "retained read");
        assert.equal(baseline.enabled, false);
        const retained = (baseline.lines as unknown[]).length;
        assert.ok(retained > 0, "already-captured lines remain readable");

        client.send({ command: "chat/draft", projectId, chatId, text: "traffic-after-disable" });
        client.send({ command: "chat/send", projectId, chatId, text: "traffic-after-disable" });
        await server.waitForMarker(lines => lines.some(line => line.includes("after-disable")), "second prompt started");
        await delay(150);
        const after = await trafficCommand(client, { command: "traffic/read", projectId }, "no new lines while off");
        assert.equal((after.lines as unknown[]).length, retained, "disabled capture appends nothing");

        const cleared = await trafficCommand(client, { command: "traffic/clear", projectId }, "cleared");
        assert.deepEqual(cleared.lines, []);
        assert.equal(cleared.enabled, false, "clear never re-enables");
      } finally {
        client.ws.terminate();
      }
    } finally {
      await server.dispose();
    }
  });

  it("answers an unknown or foreign diagnostics claim with one refusal frame", async function () {
    this.timeout(20_000);
    const server = await commandServer();
    try {
      const dirA = await realpath(await mkdtemp(join(tmpdir(), "acp-traffic-diag-a-")));
      const dirB = await realpath(await mkdtemp(join(tmpdir(), "acp-traffic-diag-b-")));
      const projectA = await server.select(dirA);
      const projectB = await server.select(dirB);
      const client = await connectClient(server.origin, server.cookie, { timeoutMs: 10_000 });
      const unbound = await connectClient(server.origin, server.cookie, { timeoutMs: 10_000 });
      try {
        // WR-03: an unclaimed read reaches its handler and gets an explicit answer.
        const unclaimedFrom = unbound.frames.length;
        unbound.send({ command: "diagnostics/read" });
        const unclaimed = await unbound.waitFor(frame => frame.t === "diagnostics", "unclaimed diagnostics answer");
        assert.equal(unclaimed.refused, true);
        assert.equal(unclaimed.projectId, null);
        assert.deepEqual(unclaimed.entries, []);
        assert.equal(unbound.frames.slice(unclaimedFrom).filter(frame => frame.t === "diagnostics").length, 1, "not a dropped command");

        await bindProject(client, projectA);

        const foreign = client.frames.length;
        client.send({ command: "diagnostics/read", projectId: projectB });
        const refused = await client.waitFor(frame => frame.t === "diagnostics" && frame.refused === true, "foreign diagnostics refusal");
        assert.deepEqual(refused.entries, []);
        assert.equal(refused.projectId, projectB);
        assert.equal(client.frames.slice(foreign).filter(frame => frame.t === "diagnostics").length, 1);

        const unknown = client.frames.length;
        client.send({ command: "diagnostics/read", projectId: "not-a-project" });
        await client.waitFor(frame => frame.t === "diagnostics" && frame.projectId === "not-a-project", "unknown diagnostics refusal");
        assert.equal(client.frames.slice(unknown).filter(frame => frame.t === "diagnostics").length, 1);

        // WR-10: bindProject already buffered an own-project diagnostics frame;
        // require the answer to arrive after this send.
        const ownFrom = client.frames.length;
        client.send({ command: "diagnostics/read", projectId: projectA });
        const own = await client.waitFor(
          frame => client.frames.indexOf(frame) >= ownFrom && frame.t === "diagnostics" && frame.projectId === projectA,
          "own diagnostics",
        );
        assert.equal(own.refused, undefined);
      } finally {
        client.ws.terminate();
        unbound.ws.terminate();
      }
    } finally {
      await server.dispose();
    }
  });

  it("launch preview sentinels never reach traffic lines, diagnostics or the report (AM-10)", async function () {
    this.timeout(40_000);
    const server = await commandServer();
    try {
      const dir = await realpath(await mkdtemp(join(tmpdir(), "acp-traffic-sentinel-")));
      const projectId = await server.select(dir);
      const client = await connectClient(server.origin, server.cookie, { timeoutMs: 10_000 });
      try {
        client.send({ command: "welcome/click", projectId, name: "smoke" });
        const consent = await client.waitFor(frame => frame.t === "view" && frame.view === "consent", "consent card");
        client.send({ command: "consent/accept", projectId, chatId: consent.chatId });
        const chat = await client.waitFor(frame => frame.t === "view" && frame.view === "show-chat", "show-chat");
        const chatId = chat.chatId as string;
        await waitForChatReady(client, projectId);

        await trafficCommand(client, { command: "traffic/enable", projectId, acknowledge: true }, "enabled");
        client.send({ command: "chat/draft", projectId, chatId, text: "sentinel-one" });
        client.send({ command: "chat/send", projectId, chatId, text: "sentinel-one" });
        await server.waitForMarker(lines => lines.some(line => line === "prompt-done"), "turn settled");

        // The real agent definition carries both sentinels; the wire, the diagnostics
        // ring and the report must project none of them.
        const assertNoLaunchPreview = (serialized: string, label: string): void => {
          for (const value of [ARGV_SENTINEL, ENV_SENTINEL, server.markerPath]) {
            assert.equal(serialized.includes(value), false, `${label} leaked ${value}`);
          }
        };

        const traffic = await readTrafficUntil(
          client,
          projectId,
          frame => (frame.lines as unknown[]).length > 0,
          "captured lines",
        );
        assertNoLaunchPreview(JSON.stringify(traffic), "traffic frame");

        const diagnosticsFrom = client.frames.length;
        client.send({ command: "diagnostics/read", projectId });
        const diagnostics = await client.waitFor(
          frame => frame.t === "diagnostics" && client.frames.indexOf(frame) >= diagnosticsFrom,
          "diagnostics frame",
        );
        assertNoLaunchPreview(JSON.stringify(diagnostics), "diagnostics frame");

        client.send({ command: "report/read", projectId });
        const report = await client.waitFor(
          frame => frame.t === "report" && (frame.project as Frame | undefined)?.projectId === projectId,
          "report frame",
        );
        assertNoLaunchPreview(JSON.stringify(report), "report frame");
        const shapes = (report.project as Frame).launchShapes as Array<Record<string, unknown>>;
        assert.ok(
          shapes.some(shape => shape.name === "smoke" && shape.argCount === 3 && shape.hasEnv === true),
          "the report still names the launch shape without its values",
        );
      } finally {
        client.ws.terminate();
      }
    } finally {
      await server.dispose();
    }
  });
});
