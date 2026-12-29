// The shared real-child connection helper: both protocol versions handshake
// through the production peer connector over a scripted child's stdio.
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { PassThrough } from "node:stream";
import type { ChatHooks } from "../src/chat/chatTypes.js";
import { createRealConnection } from "./support/realAgentConnection.js";

function scriptedChild(): ChildProcess {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  let partial = "";
  stdin.on("data", (bytes: Buffer) => {
    partial += bytes.toString();
    const frames = partial.split("\n");
    partial = frames.pop() ?? "";
    for (const frame of frames.filter(Boolean)) {
      const message = JSON.parse(frame) as { id?: number; method?: string; params?: { protocolVersion?: number } };
      if (message.id === undefined || message.method !== "initialize") continue;
      const protocolVersion = message.params?.protocolVersion ?? 1;
      const result = protocolVersion === 2
        ? { protocolVersion, info: { name: "scripted", version: "1" }, capabilities: {}, authMethods: [] }
        : {
          protocolVersion,
          agentCapabilities: {},
          agentInfo: { name: "scripted", version: "1" },
          authMethods: [],
        };
      stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: message.id, result })}\n`);
    }
  });
  return { stdin, stdout, stderr } as unknown as ChildProcess;
}

const hooks = {
  requestScope: () => ({ state: "request-only" }),
  onUpdate: () => {},
  openRequest: () => ({ requestId: "r", settled: true, resolveOnce: () => false }),
} as unknown as ChatHooks;

describe("support/createRealConnection", () => {
  for (const version of ["v1", "v2"] as const) {
    it(`handshakes over the production ${version} connector`, async () => {
      const connection = createRealConnection({
        child: scriptedChild(),
        hooks,
        definition: { command: "scripted", protocol: version },
        label: "real-conn-test",
        clientVersion: "0.0.0-test",
      });
      try {
        const init = await connection.peer.initialize();
        assert.equal(init.protocolVersion, version === "v2" ? 2 : 1);
        assert.equal(init.agentInfo?.name, "scripted");
      } finally {
        connection.close();
      }
    });
  }
});
