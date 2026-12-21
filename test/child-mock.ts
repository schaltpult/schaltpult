// Child-process mock for spawn/stdio/crash tests, keyed off MOCK_SCRIPT:
//   acp         — minimal line-driven ACP agent over stdin/stdout
//   argv-echo   — prints process.argv.slice(2) as one ndJSON line, exits 0
//   env-echo    — prints process.env as one ndJSON line, exits 0
//   cwd-echo    — prints process.cwd() as one ndJSON line, exits 0

import { createInterface } from "node:readline";

const script = process.env.MOCK_SCRIPT ?? "";
const sessionId = process.env.MOCK_SESSION_ID ?? "mock-session";
const tag = process.env.MOCK_TAG ?? "child-mock";
// MOCK_AUTH "agent:<methodId>" | "terminal:<methodId>": advertise one
// authMethod and gate session/new + session/prompt with -32000 until
// cleared — agent-type on `authenticate`, terminal-type on a fresh
// `initialize` (the post-login reconnect), mirroring test/mocks/agent.ts.
const authSpec = process.env.MOCK_AUTH ?? "";
// MOCK_STREAM_CHUNKS: indexed `session/update` chunks per prompt.
const chunkCount = Math.max(1, Number(process.env.MOCK_STREAM_CHUNKS ?? "1"));
// MOCK_RESUME: advertise sessionCapabilities.resume and answer
// session/resume — lets reconnect tests restore the prior session (06.2-05).
const resumable = process.env.MOCK_RESUME === "1";

let authenticated = authSpec === "";
let initializeCount = 0;

function authMethod(): { id: string; type: "agent" | "terminal" } | undefined {
  if (authSpec === "") return undefined;
  const [type, id] = authSpec.split(":");
  return { id: id ?? "login", type: type as "agent" | "terminal" };
}

function send(frame: unknown): void {
  process.stdout.write(`${JSON.stringify(frame)}\n`);
}

async function main(): Promise<void> {
  switch (script) {
    case "argv-echo":
      send(process.argv.slice(2));
      return;
    case "env-echo":
      send(process.env);
      return;
    case "cwd-echo":
      send(process.cwd());
      return;
    case "stderr-crash":
      process.stderr.write("mock agent crashed intentionally\n");
      process.exit(1);
    case "acp":
      return runAcp();
    default:
      process.stderr.write(`unknown MOCK_SCRIPT: ${script}\n`);
      process.exit(2);
  }
}

interface JsonRpcFrame {
  jsonrpc: string;
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
}

async function runAcp(): Promise<void> {
  const lines = createInterface({ input: process.stdin });
  lines.on("line", (line) => {
    if (line.trim() === "") return;
    let frame: JsonRpcFrame;
    try {
      frame = JSON.parse(line) as JsonRpcFrame;
    } catch {
      process.stderr.write(`unparseable line: ${line}\n`);
      return;
    }
    if (frame.id === undefined || frame.method === undefined) return;
    switch (frame.method) {
      case "initialize":
        initializeCount += 1;
        if (authMethod()?.type === "terminal" && initializeCount > 1) {
          authenticated = true; // post-login reconnect
        }
        send({
          jsonrpc: "2.0",
          id: frame.id,
          result: {
            protocolVersion: 1,
            agentCapabilities: resumable ? { sessionCapabilities: { resume: {} } } : {},
            agentInfo: { name: "child-mock", version: "0" },
            authMethods: authMethod() ? [{ ...authMethod()!, name: authMethod()!.id }] : [],
          },
        });
        return;
      case "authenticate":
        if (authMethod()?.type === "agent") authenticated = true;
        send({ jsonrpc: "2.0", id: frame.id, result: {} });
        return;
      case "session/new":
        if (!authenticated) {
          send({ jsonrpc: "2.0", id: frame.id, error: { code: -32000, message: "Authentication required" } });
          return;
        }
        send({
          jsonrpc: "2.0",
          id: frame.id,
          result: { sessionId },
        });
        return;
      case "session/prompt":
        if (!authenticated) {
          send({ jsonrpc: "2.0", id: frame.id, error: { code: -32000, message: "Authentication required" } });
          return;
        }
        for (let i = 0; i < chunkCount; i++) {
          send({
            jsonrpc: "2.0",
            method: "session/update",
            params: {
              sessionId,
              update: {
                sessionUpdate: "agent_message_chunk",
                content: { type: "text", text: `${tag} says hello #${i}` },
              },
            },
          });
        }
        send({
          jsonrpc: "2.0",
          id: frame.id,
          result: { stopReason: "end_turn" },
        });
        return;
      case "session/resume":
        send({ jsonrpc: "2.0", id: frame.id, result: {} });
        return;
      default:
        send({
          jsonrpc: "2.0",
          id: frame.id,
          error: { code: -32601, message: `child-mock: no handler for ${frame.method}` },
        });
    }
  });
  return new Promise((resolve) => lines.on("close", resolve));
}

void main();
