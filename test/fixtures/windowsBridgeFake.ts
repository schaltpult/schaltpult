// Protocol stand-in for windowsBridge.ps1, so the Windows control handshake and
// immediate force path can be exercised on any host. It speaks the same private
// pipe messages and records every observed event to the trace path argument.

import { appendFileSync, unlinkSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";

const [pipeName, mode = "normal", traceArg] = process.argv.slice(2);
const tracePath = traceArg ?? process.env.ACP_FAKE_TRACE;
const socketPath = `\\\\.\\pipe\\${pipeName}`;
const GRACE_MS = 5000;

let server: Server | undefined;
let client: Socket | undefined;
let grace: NodeJS.Timeout | undefined;
let retired = false;

function record(event: string): void {
  if (tracePath !== undefined) appendFileSync(tracePath, `${event} ${Date.now()}\n`);
}

function cleanup(): void {
  if (grace !== undefined) { clearTimeout(grace); grace = undefined; }
  client?.destroy();
  server?.close();
  // process.exit() does not wait for the server's own unlink.
  if (process.platform !== "win32") {
    try { unlinkSync(socketPath); } catch { /* already gone */ }
  }
}

function retire(reason: string): void {
  if (retired) return;
  retired = true;
  record(`retire:${reason}`);
  const finish = () => { cleanup(); process.exit(0); };
  if (client !== undefined && !client.destroyed) {
    // Mirror the bridge: advertise retirement before the process disappears.
    client.write(`${JSON.stringify({ type: "retiring" })}\n`, () => setTimeout(finish, 10));
  } else {
    finish();
  }
}

function onRequest(line: string): void {
  const message = JSON.parse(line) as { command?: unknown; type?: string };
  if (message.command !== undefined) {
    record("config");
    if (mode === "error") {
      client?.write(`${JSON.stringify({ type: "error", error: "fake helper failure" })}\n`);
      return;
    }
    if (mode === "control-close") {
      record("control-close");
      client?.destroy();
      return;
    }
    if (mode !== "no-ready") {
      client?.write(`${JSON.stringify({ type: "ready" })}\n`);
      record("ready");
    }
    return;
  }
  if (message.type === "input") {
    record(`input:${line.length}`);
    record(`bytes:${Buffer.from(String((message as { data?: unknown }).data), "base64").length}`);
    return;
  }
  if (message.type === "stop") {
    record("stop");
    if (mode === "retirement-hold") {
      client?.write(`${JSON.stringify({ type: "retiring" })}\n`);
      record("retiring");
    }
    grace ??= setTimeout(() => retire("grace"), GRACE_MS);
    return;
  }
  if (message.type === "force") {
    record("force");
    retire("force");
    return;
  }
  record(`invalid:${String(message.type)}`);
}

function listen(): void {
  if (retired) return;
  server = createServer((socket) => {
    record("connect");
    client = socket;
    let text = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      text += chunk;
      let index: number;
      while ((index = text.indexOf("\n")) !== -1) {
        const line = text.slice(0, index);
        text = text.slice(index + 1);
        try { onRequest(line); } catch (error) { record(`parse-error:${String(error)}`); }
      }
    });
    socket.once("close", () => record("control-close"));
  });
  server.listen(socketPath, () => record("listening"));
}

// Inherited stdin carries lifetime only, exactly like the real helper.
process.stdin.resume();
process.stdin.on("end", () => { record("lifetime-eof"); retire("lifetime"); });
process.stdin.on("error", () => { record("lifetime-error"); retire("lifetime"); });

if (mode.startsWith("delay:")) {
  record("delayed-listen");
  setTimeout(listen, Number(mode.slice("delay:".length)));
} else {
  listen();
}

// Node runs no exit handler for a default SIGTERM, so unlink explicitly.
process.on("SIGTERM", () => { record("sigterm"); cleanup(); process.exit(0); });
process.on("exit", cleanup);
