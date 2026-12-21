#!/usr/bin/env node
// ACP peer smoke (plan V8 task 5). Drives the compiled app modules in
// `dist-test/` (they expose src/protocol/* and the real spawn/transport
// layers) against one agent:
//   negotiate (--protocol) -> newSession -> prompt -> idle -> list ->
//   open with replay -> close.
// Prints one `step <name>: ok` line per step and `SMOKE OK`, or
// `SMOKE FAIL <step>: <reason>` plus the last 20 raw frames (redacted) and a
// non-zero exit. The agent's process tree is killed on every exit path.

import { existsSync } from "node:fs";
import { mkdir, mkdtemp } from "node:fs/promises";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";
import {
  client as clientV1,
  methods as methodsV1,
} from "@agentclientprotocol/sdk/unstable";
import {
  client as clientV2,
  methods as methodsV2,
  ndJsonStream,
} from "@agentclientprotocol/sdk/experimental/v2/unstable";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");
const DIST = join(ROOT, "dist-test");
const CLIENT_NAME = "acp-peer-smoke";
const CLIENT_VERSION = "0.0.0-smoke";
const TURN_TIMEOUT_MS = 180_000;
const SCRIPT_EXTENSIONS = new Set([".ts", ".js", ".mjs", ".cjs"]);

function usage(message) {
  if (message !== undefined) console.error(message);
  console.error(
    "usage: node scripts/acp-peer-smoke.mjs --agent <path> --protocol v1|v2|auto --expect-version 1|2 " +
    "[--model <model>] [--cwd <dir>] [--env KEY=VALUE]...",
  );
  process.exit(2);
}

function parseArgs(argv) {
  const parsed = {
    agent: undefined,
    model: "opencode-go:deepseek-v4.1-flash",
    cwd: undefined,
    protocol: "auto",
    expectVersion: undefined,
    env: {},
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => {
      const value = argv[++i];
      if (value === undefined || value.startsWith("--")) usage(`${arg} needs a value`);
      return value;
    };
    switch (arg) {
      case "--agent": parsed.agent = next(); break;
      case "--model": parsed.model = next(); break;
      case "--cwd": parsed.cwd = next(); break;
      case "--protocol": parsed.protocol = next(); break;
      case "--expect-version": parsed.expectVersion = Number(next()); break;
      case "--env": {
        const entry = next();
        const eq = entry.indexOf("=");
        if (eq <= 0) usage(`--env expects KEY=VALUE, got ${entry}`);
        parsed.env[entry.slice(0, eq)] = entry.slice(eq + 1);
        break;
      }
      case "--help":
      case "-h":
        usage();
        break;
      default:
        usage(`unknown argument: ${arg}`);
    }
  }
  if (parsed.agent === undefined) usage("--agent is required");
  if (!["v1", "v2", "auto"].includes(parsed.protocol)) usage("--protocol must be v1, v2 or auto");
  if (parsed.expectVersion !== 1 && parsed.expectVersion !== 2) usage("--expect-version must be 1 or 2");
  return parsed;
}

const options = parseArgs(process.argv.slice(2));

if (!existsSync(DIST)) {
  console.log("SMOKE FAIL setup: dist-test is missing — run `node scripts/tsc-test.mjs` first");
  process.exit(1);
}

const load = (rel) => import(pathToFileURL(join(DIST, rel)).href);
const { negotiateProtocol } = await load("src/protocol/negotiate.js");
const { agentStdio, connectTransport } = await load("src/connection/transport.js");
const { createV1Peer } = await load("src/protocol/v1/peer.js");
const { createV2Peer } = await load("src/protocol/v2/peer.js");
const { observeInitializeExchange, v2ClientProfile } = await load("src/protocol/v2/initialize.js");
const { spawnAgent } = await load("src/connection/spawn.js");

const frames = [];
const live = new Set();
let activePeer;
let peer;

function redact(text) {
  return text
    .replace(/("(?:[^"]*(?:token|secret|password|authorization|api[_-]?key|access[_-]?key|credential)[^"]*)"\s*:\s*)"[^"]*"/gi, '$1"[redacted]"')
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [redacted]")
    .replace(/\bsk-[A-Za-z0-9_-]{16,}\b/g, "sk-[redacted]")
    .replace(/\b[A-Za-z0-9_-]{24,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, "[redacted-jwt]");
}

function recordFrame(direction, frame) {
  frames.push(`${direction} ${redact(frame)}`);
  while (frames.length > 20) frames.shift();
}

function killEverything() {
  for (const spawned of [...live]) {
    try {
      spawned.forceKill();
    } catch {
      // already gone
    }
  }
}

process.on("exit", killEverything);
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    killEverything();
    process.exit(signal === "SIGINT" ? 130 : 143);
  });
}

function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms} ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** Poll a predicate with a hard deadline (state can be read, never awaited). */
function waitUntil(predicate, ms, label) {
  return withTimeout((async () => {
    while (!predicate()) await new Promise((resolveNow) => setTimeout(resolveNow, 10));
  })(), ms, label);
}

let agentText = "";
let replayComplete = false;
let sawStateUpdate = false;
let currentState = "idle";
/** V9: the user messages the agent reported, in first-seen order. */
const userTextById = new Map();
let currentStep = "setup";

function onUpdate(params) {
  if (typeof params !== "object" || params === null) return;
  const update = params.update;
  if (typeof update !== "object" || update === null) return;
  switch (update.sessionUpdate) {
    case "state_update":
      sawStateUpdate = true;
      currentState = typeof update.state === "string" ? update.state : currentState;
      return;
    case "user_message":
    case "user_message_chunk": {
      const messageId = typeof update.messageId === "string" ? update.messageId : "";
      if (messageId.length === 0) return;
      const content = update.content;
      const text = Array.isArray(content)
        ? content.map((block) => (typeof block?.text === "string" ? block.text : "")).join("")
        : typeof content?.text === "string" ? content.text : "";
      if (update.sessionUpdate === "user_message" || !userTextById.has(messageId)) {
        userTextById.set(messageId, text);
      } else {
        userTextById.set(messageId, userTextById.get(messageId) + text);
      }
      return;
    }
    case "agent_message":
    case "agent_message_chunk": {
      const content = update.content;
      if (Array.isArray(content)) {
        for (const block of content) if (typeof block?.text === "string") agentText += block.text;
      } else if (typeof content?.text === "string") {
        agentText += content.text;
      }
      return;
    }
    case "replay_complete":
      replayComplete = true;
      return;
    default:
      return;
  }
}

function connect(version, child) {
  if (version === 2) {
    const stdio = agentStdio(child, recordFrame);
    const observed = observeInitializeExchange(ndJsonStream(stdio.writable, stdio.readable));
    const app = clientV2({ name: CLIENT_NAME })
      .onNotification(methodsV2.client.session.update, (ctx) => onUpdate(ctx.params));
    const conn = app.connect(observed.stream);
    return {
      peer: createV2Peer(conn, v2ClientProfile(CLIENT_NAME, CLIENT_VERSION), {
        clientVersion: CLIENT_VERSION,
        logLine: () => {},
        observedProtocolVersion: observed.protocolVersion,
      }),
      close: (error) => conn.close(error),
    };
  }
  const app = clientV1({ name: CLIENT_NAME })
    .onNotification(methodsV1.client.session.update, (ctx) => onUpdate(ctx.params));
  const conn = app.connect(connectTransport(child, recordFrame));
  return {
    peer: createV1Peer(conn, undefined, { clientVersion: CLIENT_VERSION, logLine: () => {} }),
    close: (error) => conn.close(error),
  };
}

function fail(stepName, error) {
  const reason = error instanceof Error ? error.message : String(error);
  console.log(`SMOKE FAIL ${stepName}: ${reason}`);
  if (frames.length > 0) {
    console.error("last frames:");
    for (const frame of frames) console.error(`  ${frame}`);
  }
  process.exitCode = 1;
}

async function main() {
  const cwd = options.cwd ?? await (async () => {
    const parent = join(ROOT, "temp", "acpv2-smoke");
    await mkdir(parent, { recursive: true });
    return mkdtemp(join(parent, "run-"));
  })();
  if (options.cwd !== undefined) await mkdir(options.cwd, { recursive: true });
  console.log(`agent: ${options.agent}`);
  console.log(`cwd: ${cwd}`);
  console.log(`protocol: ${options.protocol} (expect v${options.expectVersion})`);

  const scriptLike = SCRIPT_EXTENSIONS.has(extname(options.agent));
  // A script agent runs through this Node binary; its path must be absolute
  // because the child's cwd is the agent working directory.
  const agentPath = scriptLike ? resolve(process.cwd(), options.agent) : options.agent;
  const definition = {
    command: scriptLike ? process.execPath : agentPath,
    args: [...(scriptLike ? ["--no-warnings", agentPath] : []), "--acp", "--model", options.model],
    env: { ...options.env },
    protocol: options.protocol,
  };

  currentStep = "negotiate";
  const attempt = (version) => {
    const effective = { ...definition, protocol: version === 2 ? "v2" : "v1" };
    const spawned = spawnAgent(effective, cwd);
    live.add(spawned);
    spawned.onStderrLine((line) => recordFrame("stderr", line));
    const connection = connect(version, spawned.child);
    return {
      peer: connection.peer,
      initialize: async () => connection.peer.initialize(),
      discard: async () => {
        connection.close();
        try {
          await spawned.kill();
        } finally {
          live.delete(spawned);
        }
      },
    };
  };

  // Keep the peer of the successful attempt; a discarded attempt's handle is
  // replaced by the next attempt's.
  const trackedAttempt = (version, negotiated) => {
    const created = attempt(version, negotiated);
    return {
      initialize: async () => {
        const init = await created.initialize();
        activePeer = created.peer;
        return init;
      },
      discard: created.discard,
    };
  };

  const negotiated = await withTimeout(
    negotiateProtocol({
      protocol: options.protocol,
      agentName: "smoke",
      definition,
      attempt: trackedAttempt,
      onFallback: () => console.log("step fallback: v2 probe answered v1; reconnected with v1"),
      log: (line) => console.log(line),
    }),
    60_000,
    "negotiate",
  );
  if (negotiated.version !== options.expectVersion) {
    throw new Error(`negotiated v${negotiated.version}, expected v${options.expectVersion}`);
  }
  console.log(`step negotiate: ok (ACP v${negotiated.version}${negotiated.fellBackFromV2 ? ", fell back from v2" : ""})`);

  currentStep = "new";
  peer = activePeer;
  if (peer === undefined) throw new Error("no live peer after negotiation");
  const session = await withTimeout(peer.newSession({ cwd }), 30_000, "session/new");
  const sessionId = session.sessionId;
  if (typeof sessionId !== "string" || sessionId.length === 0) throw new Error("session/new returned no sessionId");
  console.log(`step new: ok (${sessionId})`);

  currentStep = "prompt";
  const firstText = "Reply with exactly OK";
  const secondText = "Then reply with exactly TWO";
  userTextById.clear();
  const promptResult = await withTimeout(
    peer.prompt({
      sessionId,
      prompt: [{ type: "text", text: firstText }],
      ...(negotiated.version === 2 ? { idempotencyKey: randomUUID() } : {}),
    }),
    30_000,
    "first session/prompt response",
  );
  let secondResult;
  if (negotiated.version === 2) {
    // V9 (D6): send the next prompt while the first turn is running. The
    // agent inserts it at once or holds it and inserts it after the idle.
    await waitUntil(() => currentState === "running" || agentText.length > 0, 30_000, "first turn running");
    secondResult = await withTimeout(
      peer.prompt({
        sessionId,
        prompt: [{ type: "text", text: secondText }],
        idempotencyKey: randomUUID(),
      }),
      30_000,
      "second session/prompt response",
    );
    const firstId = promptResult.accepted.messageId;
    const secondId = secondResult.accepted.messageId;
    if (typeof firstId !== "string" || typeof secondId !== "string") {
      throw new Error("a v2 prompt response carried no messageId");
    }
    if (firstId === secondId) throw new Error("the two submissions must carry distinct messageIds");
  } else {
    await withTimeout((async () => { while (currentState !== "idle") await new Promise((r) => setTimeout(r, 10)); })(), TURN_TIMEOUT_MS, "turn idle");
  }
  // The session ends idle with both answers on the wire (a held prompt starts
  // its own work after the first idle, so the last idle follows both).
  await waitUntil(
    () => currentState === "idle" && agentText.includes("OK") && (negotiated.version !== 2 || agentText.includes("TWO")),
    TURN_TIMEOUT_MS,
    "turn idle with both answers",
  );
  if (!agentText.includes("OK")) throw new Error(`agent text does not contain OK (got ${JSON.stringify(agentText)})`);
  if (negotiated.version === 2) {
    const order = [...userTextById.values()];
    if (order[0] !== firstText || order[1] !== secondText) {
      throw new Error(`user messages are not reported in submission order (got ${JSON.stringify(order)})`);
    }
  }
  if (negotiated.version === 2 && !sawStateUpdate) throw new Error("no state_update observed on a v2 turn");
  console.log(`step prompt: ok (${JSON.stringify(agentText.slice(0, 120))})`);

  currentStep = "list";
  const listed = await withTimeout(peer.listSessions({ cwd }), 30_000, "session/list");
  const sessions = Array.isArray(listed?.sessions) ? listed.sessions : [];
  if (!sessions.some((entry) => entry?.sessionId === sessionId)) {
    throw new Error(`session/list does not contain ${sessionId}`);
  }
  console.log(`step list: ok (${sessions.length} session(s))`);

  currentStep = "open";
  replayComplete = false;
  await withTimeout(peer.openSession({ mode: "load", sessionId, cwd }), 60_000, "session/resume replay");
  if (negotiated.version === 2 && !replayComplete) throw new Error("v2 replay did not report replay_complete");
  console.log(`step open: ok${negotiated.version === 2 ? " (replay_complete)" : ""}`);

  currentStep = "close";
  await withTimeout(peer.closeSession(sessionId), 30_000, "session/close");
  console.log("step close: ok");
  console.log("SMOKE OK");
}

try {
  await main();
} catch (error) {
  fail(currentStep, error);
} finally {
  try {
    peer?.close();
  } catch {
    // already closed
  }
  for (const spawned of [...live]) {
    try {
      await spawned.kill();
    } catch {
      // kill failure must not mask the smoke result
    }
    live.delete(spawned);
  }
}
