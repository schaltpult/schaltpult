// Messages refactor 3B, web app host: the channel runs every authorized command
// under the dispatcher boundary. A handler that throws becomes internal.unexpected
// for the acting tab only, plus a diagnostics entry the message's diagnosticRef
// names (readable through diagnostics/read, the drawer's source). Real standalone
// server, real WebSockets.
import assert from "node:assert/strict";
import type { UserMessage } from "../src/messages/model.js";
import { startStandaloneFixture } from "./support/isolatedServer.js";
import type { WsClient } from "./support/wsClient.js";

describe("dispatcher boundary on the standalone server (3B)", () => {
  it("a throwing handler raises internal.unexpected for the acting tab with a diagnostics ref; a normal command stays silent", async () => {
    const server = await startStandaloneFixture({
      port: 0,
      tmpPrefix: "acp-msg-boundary-",
      agents: () => ({ one: { command: process.execPath, args: ["-e", "0"], displayName: "Agent One" } }),
    });
    const clients: WsClient[] = [];
    try {
      const { projectId } = server;
      const open = async (): Promise<WsClient> => {
        const client = await server.connect();
        clients.push(client);
        client.send({ command: "webview/ready", projectId });
        await client.waitFor((frame) => frame.t === "messages", "messages snapshot");
        return client;
      };
      const a = await open();
      const b = await open();

      // A normal command: no message, no diagnostics entry.
      a.send({ command: "diagnostics/read", projectId });
      await a.waitFor((f) => f.t === "diagnostics", "diagnostics frame");
      assert.equal(a.frames.some((f) => f.t === "message/set"), false);

      // Make the message/dismiss handler throw: its center lookup fails.
      const centers = server.runtime.server.messageCenters;
      centers.forProject(projectId); // the center the boundary raises through
      const original = centers.existing;
      centers.existing = () => { throw new Error("center lookup exploded"); };
      try {
        a.send({ command: "message/dismiss", projectId, key: "anything" });
        const frame = await a.waitFor(
          (f) => f.t === "message/set" && (f.message as UserMessage).code === "internal.unexpected",
          "internal.unexpected on the acting tab",
        );
        const message = frame.message as UserMessage;
        assert.equal(message.text, "Something went wrong.");
        assert.deepEqual(message.scope, { kind: "project", projectId });
        assert.equal(message.owner, "host");
        assert.equal(typeof message.diagnosticRef, "number");

        // The diagnostics entry the ref names.
        a.send({ command: "diagnostics/read", projectId });
        const read = await a.waitFor(
          (f) => f.t === "diagnostics" && Array.isArray(f.entries) && (f.entries as Array<{ seq: number }>).some((e) => e.seq === message.diagnosticRef),
          "the diagnostics entry named by diagnosticRef",
        );
        const entry = (read.entries as Array<{ seq: number; kind: string; detail?: string }>).find((e) => e.seq === message.diagnosticRef)!;
        assert.equal(entry.kind, "error");
        assert.equal(entry.detail, "center lookup exploded");

        // Only the acting tab sees it: tab B's own round trip returns after
        // the dismiss, and its socket received no message/set.
        b.send({ command: "diagnostics/read", projectId });
        await b.waitFor((f) => f.t === "diagnostics", "diagnostics round trip on tab B");
        assert.equal(b.frames.some((f) => f.t === "message/set"), false, "the other tab is not told");
      } finally {
        centers.existing = original;
      }
    } finally {
      for (const client of clients) client.ws.close();
      await server.dispose().catch(() => {});
    }
  });
});
