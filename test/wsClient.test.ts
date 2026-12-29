import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import WebSocket, { WebSocketServer } from "ws";
import { createFrameClient } from "./support/wsClient.js";

type Frame = Record<string, unknown>;

async function startFrameServer(): Promise<{
  port: number;
  sockets: Set<WebSocket>;
  close(): Promise<void>;
}> {
  const server = createServer();
  const wss = new WebSocketServer({ server });
  const sockets = new Set<WebSocket>();
  wss.on("connection", (socket) => { sockets.add(socket); });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    port: (server.address() as AddressInfo).port,
    sockets,
    close: async () => {
      for (const socket of sockets) socket.terminate();
      wss.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

async function openSocket(port: number): Promise<WebSocket> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/`);
  await new Promise<void>((resolve, reject) => {
    ws.once("open", () => resolve());
    ws.once("error", reject);
  });
  return ws;
}

describe("createFrameClient (SUP-F2)", () => {
  it("resolves already-seen and future frames, and sends JSON messages", async () => {
    const server = await startFrameServer();
    const ws = await openSocket(server.port);
    const client = createFrameClient<Frame>(ws);
    try {
      const [peer] = [...server.sockets];
      assert.ok(peer);
      peer.send(JSON.stringify({ type: "first", n: 1 }));
      assert.deepEqual(await client.waitFor(frame => frame.type === "first", "first"), { type: "first", n: 1 });
      assert.deepEqual(await client.waitFor(frame => frame.type === "first", "already seen"), { type: "first", n: 1 });
      peer.once("message", (data) => peer.send(JSON.stringify({ type: "echo", echo: JSON.parse(data.toString()) as unknown })));
      const pending = client.waitFor(frame => frame.type === "echo", "future echo");
      client.send({ ping: 1 });
      assert.deepEqual(await pending, { type: "echo", echo: { ping: 1 } });
    } finally {
      client.terminate();
      await server.close();
    }
  });

  it("times out naming the recent frame trace and rejects pending waiters on close", async () => {
    const server = await startFrameServer();
    const ws = await openSocket(server.port);
    const client = createFrameClient<Frame>(ws, { timeoutMs: 100 });
    try {
      const [peer] = [...server.sockets];
      assert.ok(peer);
      for (let i = 0; i < 30; i += 1) peer.send(JSON.stringify({ type: `f${i}`, view: "v" }));
      await client.waitFor(frame => frame.type === "f29", "frames arrived");
      await assert.rejects(
        client.waitFor(() => false, "missing frame", 0, 30),
        (error: Error) => /timed out waiting for missing frame/.test(error.message)
          && /recent frames:/.test(error.message)
          && !error.message.includes("f0"),
      );
      const pending = client.waitFor(() => false, "forever", 0, 5000);
      client.close();
      await assert.rejects(pending, /socket client disposed/);
    } finally {
      client.terminate();
      await server.close();
    }
  });

  it("sync sends diagnostics/read and resolves after its reply", async () => {
    const server = await startFrameServer();
    const ws = await openSocket(server.port);
    const client = createFrameClient<Frame>(ws, { timeoutMs: 1000 });
    try {
      const [peer] = [...server.sockets];
      assert.ok(peer);
      peer.on("message", (data) => {
        const request = JSON.parse(data.toString()) as { command?: string; projectId?: string };
        assert.equal(request.command, "diagnostics/read");
        peer.send(JSON.stringify({ t: "diagnostics", projectId: request.projectId ?? null }));
      });
      await client.sync("p1");
      assert.equal(client.frames.some(frame => frame.t === "diagnostics"), true);
    } finally {
      client.terminate();
      await server.close();
    }
  });

  it("assertNoFrame syncs, excludes the barrier reply, and names offending frames", async () => {
    const server = await startFrameServer();
    const ws = await openSocket(server.port);
    const client = createFrameClient<Frame>(ws, { timeoutMs: 1000 });
    try {
      const [peer] = [...server.sockets];
      assert.ok(peer);
      peer.on("message", () => {
        peer.send(JSON.stringify({ t: "diagnostics", entries: [] }));
        peer.send(JSON.stringify({ t: "late", chatId: "c1" }));
      });
      await assert.rejects(
        client.assertNoFrame(0, frame => frame.t === "late", "no late frames"),
        /no late frames: received 1 unexpected frame\(s\): late/,
      );
      await client.assertNoFrame(0, frame => frame.t === "never", "no never frames");
    } finally {
      client.terminate();
      await server.close();
    }
  });

  it("closeAndWait keeps recording a late frame until the close handshake ends", async () => {
    const server = await startFrameServer();
    const ws = await openSocket(server.port);
    const client = createFrameClient<Frame>(ws, { timeoutMs: 1000 });
    try {
      const [peer] = [...server.sockets];
      assert.ok(peer);
      peer.on("message", () => {
        peer.send(JSON.stringify({ t: "late", n: 1 }));
      });
      client.send({ command: "ping" });
      await client.closeAndWait();
      assert.deepEqual(client.frames.filter(frame => frame.t === "late"), [{ t: "late", n: 1 }]);
    } finally {
      client.terminate();
      await server.close();
    }
  });
});
