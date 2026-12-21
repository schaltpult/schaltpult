// A legacy, v1-only ACP agent (plan V4 task 6, used from V8). It speaks raw
// NDJSON and answers a v2 `initialize` with `protocolVersion: 1`, exactly as
// an old agent does. No SDK import: the reply must not pass through the v2
// SDK, whose agent side refuses to serialize a non-v2 initialize response.

import { createInterface } from "node:readline";

const write = (message: unknown): void => {
  process.stdout.write(`${JSON.stringify(message)}\n`);
};

const reply = (id: unknown, result: unknown): void => write({ jsonrpc: "2.0", id, result });
const fail = (id: unknown, code: number, message: string): void =>
  write({ jsonrpc: "2.0", id, error: { code, message } });

const sessions = new Set<string>();
let nextSession = 0;

const reader = createInterface({ input: process.stdin });
reader.on("line", (line: string) => {
  if (line.trim().length === 0) return;
  let message: Record<string, unknown>;
  try {
    message = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return;
  }
  const id = message.id;
  const method = message.method;
  if (typeof method !== "string") return;
  switch (method) {
    case "initialize": {
      const params = message.params as { protocolVersion?: unknown } | undefined;
      if (params?.protocolVersion === 2) {
        // A real v1-only agent also logs what it did not understand; the chat
        // keeps this start-up line before the fallback notice.
        process.stderr.write("v1-only-agent: rejected ACP v2 initialize\n");
      }
      reply(id, {
        protocolVersion: 1,
        // The v1 shape: role-specific names, no required `info`.
        agentCapabilities: { loadSession: true, promptCapabilities: { image: true, embeddedContext: true } },
        agentInfo: { name: "v1-only-agent", version: "1" },
        authMethods: [],
      });
      return;
    }
    case "session/new": {
      nextSession += 1;
      const sessionId = `v1-session-${nextSession}`;
      sessions.add(sessionId);
      reply(id, { sessionId, mcpServers: [] });
      return;
    }
    case "session/load":
    case "session/resume":
      reply(id, {});
      return;
    case "session/list":
      reply(id, {
        sessions: [...sessions].map((sessionId) => ({
          sessionId,
          cwd: process.cwd(),
          title: "v1 session",
          updatedAt: new Date(0).toISOString(),
        })),
      });
      return;
    case "session/prompt": {
      const params = message.params as { sessionId?: unknown } | undefined;
      if (typeof params?.sessionId === "string") {
        write({
          jsonrpc: "2.0",
          method: "session/update",
          params: {
            sessionId: params.sessionId,
            update: {
              sessionUpdate: "agent_message_chunk",
              content: { type: "text", text: "OK" },
            },
          },
        });
      }
      reply(id, { stopReason: "end_turn" });
      return;
    }
    case "session/close":
      reply(id, {});
      return;
    case "session/set_config_option":
      reply(id, { configOptions: [] });
      return;
    case "authenticate":
    case "logout":
      reply(id, {});
      return;
    case "session/cancel":
      // Notification; no response.
      return;
    default:
      if (id !== undefined && id !== null) fail(id, -32601, `unknown method ${method}`);
  }
});

process.stdin.once("end", () => process.exit(0));
process.stdin.once("close", () => process.exit(0));
