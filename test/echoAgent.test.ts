// The echo agent (test/support/echoAgent.ts) as a real child process behind the
// production v2 client and aggregate: a normal prompt streams back as one agent
// message, `error …` ends the turn with the typed text as the agent's own error,
// and `refuse …` is rejected before insertion. A raw NDJSON block pins what one
// chat connection cannot show: the transcript replay on resume, and cancel.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { join } from "node:path";
import { createChatAggregate } from "../src/chat/chatAggregate.js";
import type { ChatAggregate } from "../src/chat/chatTypes.js";
import type { ChatMessagePort } from "../src/messages/chatPort.js";
import type { RaiseOptions } from "../src/messages/messageCenter.js";
import type { MessageCode } from "../src/messages/model.js";
import { connectV2Agent } from "../src/protocol/v2/connect.js";
import { v2ClientProfile } from "../src/protocol/v2/initialize.js";
import type { ExitInfo, SpawnedAgent } from "../src/connection/spawnTypes.js";
import { isAuthRequired } from "../src/util/errors.js";
import { noopLog } from "../src/util/log.js";

const AGENT = join(process.cwd(), "dist-test/test/support/echoAgent.js");
/** The sentence a bare `error` sends (the agent header's DEFAULT_DETAIL). */
const DEFAULT_DETAIL = "simulated error with no detail (type `error: <text>` to send one)";

async function waitFor(ready: () => boolean, what: string, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!ready()) {
    if (Date.now() > deadline) assert.fail(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function startAgent(env: NodeJS.ProcessEnv = {}): SpawnedAgent {
  const child = spawn(process.execPath, [AGENT], { env: { ...process.env, ...env }, stdio: ["pipe", "pipe", "pipe"] });
  const exited = new Promise<ExitInfo>((resolve) => {
    child.once("exit", (code, signal) => resolve({ code, signal }));
  });
  return {
    child,
    mechanism: "posix",
    exited,
    async kill() {
      child.kill("SIGTERM");
      await exited;
    },
    forceKill() {
      child.kill("SIGKILL");
    },
    onStderrLine(callback) {
      child.stderr?.on("data", (chunk: Buffer) => callback(String(chunk)));
    },
    onCrash() {},
  };
}

async function retire(spawned: SpawnedAgent): Promise<void> {
  if (spawned.child.exitCode === null && spawned.child.signalCode === null) spawned.forceKill();
  await spawned.exited;
}

type Raised = { code: MessageCode; params: unknown; opts: RaiseOptions | undefined };

function messageRecorder(): { port: ChatMessagePort; raised: Raised[] } {
  const raised: Raised[] = [];
  return {
    raised,
    port: {
      raise: (code, _scope, params, opts) => {
        raised.push({ code, params, opts });
        return undefined;
      },
      clear: () => true,
    },
  };
}

type Appended = { id: string; text: string };

async function openChat(port: ChatMessagePort): Promise<{
  chat: ChatAggregate;
  /** Every appended row with the text it had when it appeared; the reducer completes it in place. */
  appended: Appended[];
  close(): Promise<void>;
}> {
  const spawned = startAgent();
  const appended: Appended[] = [];
  // Every step after the spawn sits in this block: a throw must not leave the child running.
  let created: ChatAggregate | undefined;
  const close = async (): Promise<void> => {
    await created?.dispose().catch(() => {});
    await retire(spawned);
  };
  try {
    const chat = createChatAggregate({
      agentDefinition: { command: "node", protocol: "v2", displayName: "Fake echo" },
      cwd: "/ws",
      chatId: "chat-echo",
      deps: {
        spawnAgent: () => spawned,
        createConnection: (child, hooks) =>
          connectV2Agent({
            child,
            hooks,
            clientName: "test",
            clientVersion: "1",
            profile: v2ClientProfile("test", "1"),
            log: noopLog,
            logLine: noopLog.info,
          }),
        initialize: (peer) => peer.initialize(),
        isAuthIntent: isAuthRequired,
        isAuthRequired,
        log: noopLog,
        emit: (envelope) => {
          if (envelope.op.kind !== "append") return;
          appended.push({ id: envelope.op.item.id, text: String((envelope.op.item as { text?: unknown }).text ?? "") });
        },
        onStateChange: () => {},
        messages: port,
      },
    });
    created = chat;
    await chat.start();
    return { chat, appended, close };
  } catch (error) {
    await close();
    throw error;
  }
}

type Row = { id: string; type: string; text: string; tone?: string; subLine?: string };

function rowsOf(chat: ChatAggregate, type: string): Row[] {
  return (chat.snapshot().items as unknown as Row[]).filter((item) => item.type === type);
}

const isIdle = (chat: ChatAggregate): boolean => chat.state().turn.phase === "idle";

const COMMAND_KEYWORDS = ["help", "error", "refuse", "notice", "warn", "stop"];

/** The command list is a markdown table with one row per command. */
function isCommandList(text: string): boolean {
  return /\| You type \| What happens \|/.test(text) && COMMAND_KEYWORDS.every((keyword) => text.includes(`| \`${keyword}`));
}

describe("echo agent through the real v2 client", () => {
  it("streams a normal prompt back as one agent message and ends the turn", async () => {
    const rec = messageRecorder();
    const h = await openChat(rec.port);
    try {
      const text = "hello there, this is a longer echo text";
      h.chat.enqueuePrompt({ text });
      // A new session opens with the command list, so the echo is the second agent row.
      await waitFor(() => rowsOf(h.chat, "agent").length === 2 && isIdle(h.chat), "the echoed turn");
      const agent = rowsOf(h.chat, "agent")[1];
      assert.equal(agent.text, text);
      assert.deepEqual(rowsOf(h.chat, "user").map((row) => row.text), [text]);
      // Streamed, not sent at once: the row appeared with a prefix of its text and was then completed.
      const opening = h.appended.find((row) => row.id === agent.id)?.text;
      assert.ok(
        typeof opening === "string" && opening.length > 0 && opening.length < text.length && text.startsWith(opening),
        `the agent row opened with a prefix of the text, got ${JSON.stringify(opening)}`,
      );
      // A word that merely starts like the keyword is echoed unchanged, on the same session.
      h.chat.enqueuePrompt({ text: "errors happen" });
      await waitFor(() => rowsOf(h.chat, "agent").length === 3 && isIdle(h.chat), "the second turn");
      assert.equal(rowsOf(h.chat, "agent")[2].text, "errors happen");
      assert.deepEqual(rec.raised, []);
    } finally {
      await h.close();
    }
  });

  it("ends an `error` turn with the typed text as the agent's own error", async () => {
    const rec = messageRecorder();
    const h = await openChat(rec.port);
    try {
      h.chat.enqueuePrompt({ text: "error: disk full" });
      await waitFor(() => rec.raised.some((record) => record.code === "agent.error"), "the error record");
      const errors = () => rec.raised.filter((record) => record.code === "agent.error");
      assert.equal(errors()[0].opts?.detail, "disk full");
      const notice = rowsOf(h.chat, "notice").at(-1)!;
      assert.equal(notice.text, "Fake echo reported an error.");
      assert.equal(notice.subLine, "disk full");
      // Inserted, then failed: the bubble stays and nothing answered it but the opening command list.
      assert.deepEqual(rowsOf(h.chat, "user").map((row) => row.text), ["error: disk full"]);
      assert.deepEqual(rowsOf(h.chat, "agent").map((row) => isCommandList(row.text)), [true]);
      assert.deepEqual(errors()[0].opts?.anchor, { kind: "timeline", rowId: notice.id });
      // A bare `error` has no typed text and sends the fixed sentence.
      h.chat.enqueuePrompt({ text: "error" });
      await waitFor(() => errors().length === 2 && isIdle(h.chat), "the bare error record");
      assert.equal(errors()[1].opts?.detail, DEFAULT_DETAIL);
    } finally {
      await h.close();
    }
  });

  it("rejects a `refuse` prompt before insertion, with the typed text as the detail", async () => {
    const rec = messageRecorder();
    const h = await openChat(rec.port);
    try {
      h.chat.enqueuePrompt({ text: "refuse: bad input" });
      await waitFor(
        () => rec.raised.some((record) => record.code === "agent.rejected-request") && isIdle(h.chat),
        "the refusal record",
      );
      assert.equal(rec.raised.find((record) => record.code === "agent.rejected-request")!.opts?.detail, "bad input");
      // Never inserted: no bubble, no reply row.
      assert.deepEqual(rowsOf(h.chat, "user"), []);
      assert.deepEqual(rowsOf(h.chat, "agent"), []);
    } finally {
      await h.close();
    }
  });

  it("answers `help` with the supported commands as a markdown table", async () => {
    const rec = messageRecorder();
    const h = await openChat(rec.port);
    try {
      h.chat.enqueuePrompt({ text: "help" });
      // As the first prompt it is also the opening list: exactly one, not two.
      await waitFor(() => rowsOf(h.chat, "agent").length === 1 && isIdle(h.chat), "the help reply");
      const reply = rowsOf(h.chat, "agent")[0].text;
      assert.ok(isCommandList(reply), "the reply is the command table");
      assert.match(reply, /\| --- \| --- \|/);
      // A normal reply: no message is raised for it.
      assert.deepEqual(rec.raised, []);
    } finally {
      await h.close();
    }
  });

  it("sends `notice`, `warn` and `stop` as non-error messages", async () => {
    const rec = messageRecorder();
    const h = await openChat(rec.port);
    try {
      const notices = () => rec.raised.filter((record) => record.code === "agent.notice");
      h.chat.enqueuePrompt({ text: "notice: build finished" });
      await waitFor(() => notices().length === 1 && isIdle(h.chat), "the info notice");
      h.chat.enqueuePrompt({ text: "warn: disk almost full" });
      await waitFor(() => notices().length === 2 && isIdle(h.chat), "the warning notice");
      assert.deepEqual(
        notices().map((record) => [record.opts?.severity, record.params]),
        [
          ["info", { agent: "Fake echo", title: "build finished" }],
          ["warning", { agent: "Fake echo", title: "disk almost full" }],
        ],
      );
      // A notice is an event for the Messages bar only: no row beyond the opening command list.
      assert.deepEqual(rowsOf(h.chat, "agent").map((row) => isCommandList(row.text)), [true]);
      assert.deepEqual(rowsOf(h.chat, "notice"), []);

      h.chat.enqueuePrompt({ text: "stop: max_tokens" });
      await waitFor(() => rec.raised.some((record) => record.code === "stop.max-tokens") && isIdle(h.chat), "the stop record");
      h.chat.enqueuePrompt({ text: "stop: paused for review" });
      await waitFor(() => rec.raised.some((record) => record.code === "stop.unknown") && isIdle(h.chat), "the unknown stop record");
      assert.deepEqual(
        rowsOf(h.chat, "notice").map((row) => [row.text, row.tone]),
        [
          ["Turn ended: token limit reached.", "warning"],
          ["Turn ended (reason: paused for review)", "warning"],
        ],
      );
      // None of the four is an error.
      assert.ok(rec.raised.every((record) => record.code !== "agent.error" && record.code !== "agent.rejected-request"));
      assert.ok(rowsOf(h.chat, "notice").every((row) => row.tone !== "error"));
    } finally {
      await h.close();
    }
  });

  it("opens the first turn of a new session with the command list, once", async () => {
    const rec = messageRecorder();
    const h = await openChat(rec.port);
    try {
      // The list comes first, then the reply to the prompt.
      const turns = () => rowsOf(h.chat, "agent").map((row) => (isCommandList(row.text) ? "<commands>" : row.text));
      h.chat.enqueuePrompt({ text: "first message" });
      await waitFor(() => rowsOf(h.chat, "agent").length === 2 && isIdle(h.chat), "the opening turn");
      assert.deepEqual(turns(), ["<commands>", "first message"]);
      // Every later turn goes straight to its reply.
      h.chat.enqueuePrompt({ text: "second message" });
      await waitFor(() => rowsOf(h.chat, "agent").length === 3 && isIdle(h.chat), "the second turn");
      assert.deepEqual(turns(), ["<commands>", "first message", "second message"]);
      assert.deepEqual(rec.raised, []);
    } finally {
      await h.close();
    }
  });
});

type WireFrame = Record<string, unknown>;

/** The agent behind a raw NDJSON client: answers by request id, every other frame kept. */
function rawAgent(env: NodeJS.ProcessEnv = {}) {
  const spawned = startAgent(env);
  const child = spawned.child;
  try {
    const frames: WireFrame[] = [];
    const waiting = new Map<number, (frame: WireFrame) => void>();
    let buffer = "";
    child.stdout!.on("data", (chunk: Buffer) => {
      buffer += String(chunk);
      let index: number;
      while ((index = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 1);
        if (line.trim() === "") continue;
        const frame = JSON.parse(line) as WireFrame;
        const settle = typeof frame.id === "number" ? waiting.get(frame.id) : undefined;
        if (settle !== undefined) {
          waiting.delete(frame.id as number);
          settle(frame);
        } else {
          frames.push(frame);
        }
      }
    });
    let nextId = 0;
    const request = (method: string, params: unknown): Promise<WireFrame> =>
      new Promise((resolve, reject) => {
        const id = ++nextId;
        const timer = setTimeout(() => {
          waiting.delete(id);
          reject(new Error(`no answer to ${method}`));
        }, 5_000);
        waiting.set(id, (frame) => {
          clearTimeout(timer);
          resolve(frame);
        });
        child.stdin!.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      });
    const notify = (method: string, params: unknown): void => {
      child.stdin!.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
    };
    /** Every session/update so far, one short line each (a state, or `kind:id:text`). */
    const updates = (): string[] =>
      frames
        .filter((frame) => frame.method === "session/update")
        .map((frame) => {
          const update = (frame.params as { update: Record<string, unknown> }).update;
          const kind = String(update.sessionUpdate);
          const content = update.content as { text?: unknown } | undefined;
          // A short one-line text is shown; anything longer (the command list) is only announced.
          const text = typeof content?.text === "string" ? `:${shortText(content.text)}` : "";
          if (kind === "state_update") {
            return update.state === "idle" ? `idle:${String(update.stopReason)}` : String(update.state);
          }
          const id = typeof update.messageId === "string" ? `:${update.messageId}` : "";
          return `${kind}${id}${text}`;
        });
    return { request, notify, updates, close: () => retire(spawned) };
  } catch (err) {
    spawned.forceKill();
    throw err;
  }
}

function shortText(text: string): string {
  return text.length <= 20 && !text.includes("\n") ? text : "…";
}

async function openSession(agent: ReturnType<typeof rawAgent>): Promise<string> {
  await agent.request("initialize", { protocolVersion: 2, info: { name: "test", version: "1" }, capabilities: {} });
  const created = await agent.request("session/new", { cwd: "/ws" });
  return (created.result as { sessionId: string }).sessionId;
}

describe("echo agent on the wire", () => {
  it("replays the transcript under one replay_complete when the session is resumed", async () => {
    const agent = rawAgent();
    try {
      const sessionId = await openSession(agent);
      const idles = () => agent.updates().filter((line) => line === "idle:end_turn").length;
      for (const [index, text] of ["first", "second"].entries()) {
        await agent.request("session/prompt", { sessionId, prompt: [{ type: "text", text }] });
        await waitFor(() => idles() >= index + 1, `the ${text} turn`);
      }
      // The first turn opened with the command list; the second did not.
      assert.deepEqual(agent.updates().slice(0, 5), [
        "user_message:user-1",
        "running",
        "agent_message_chunk:help-echo-session-1:…",
        "agent_message_chunk:agent-1:first",
        "idle:end_turn",
      ]);
      const resumed = await agent.request("session/resume", { sessionId, cwd: "/ws", replayFrom: { type: "start" } });
      assert.deepEqual(resumed.result, {});
      assert.deepEqual(agent.updates().slice(-9), [
        "user_message:user-1",
        "user_message_chunk:user-1:first",
        "agent_message_chunk:help-echo-session-1:…",
        "agent_message_chunk:agent-1:first",
        "user_message:user-2",
        "user_message_chunk:user-2:second",
        "agent_message_chunk:agent-2:second",
        "replay_complete",
        "idle:end_turn",
      ]);
      const listed = await agent.request("session/list", { cwd: "/ws" });
      const sessions = (listed.result as { sessions: Array<{ sessionId: string; title?: string }> }).sessions;
      assert.deepEqual(sessions.map((session) => [session.sessionId, session.title]), [[sessionId, "first"]]);
    } finally {
      await agent.close();
    }
  });

  it("rejects a prompt still waiting with -32800 and ends the running turn as cancelled", async () => {
    // Slow chunks: the first turn is still streaming when the next prompt arrives.
    const agent = rawAgent({ ECHO_AGENT_DELAY_MS: "150" });
    try {
      const sessionId = await openSession(agent);
      const running = agent.request("session/prompt", {
        sessionId,
        prompt: [{ type: "text", text: "a slow answer that streams in many small pieces, so the turn is still running" }],
      });
      // An echoed chunk, not the opening command list.
      await waitFor(() => agent.updates().some((line) => line.startsWith("agent_message_chunk:agent-")), "the first chunk");
      const queued = agent.request("session/prompt", { sessionId, prompt: [{ type: "text", text: "queued" }] });
      agent.notify("session/cancel", { sessionId });
      assert.equal(((await queued).error as { code: number }).code, -32800);
      assert.equal(typeof (await running).result, "object");
      await waitFor(() => agent.updates().at(-1) === "idle:cancelled", "the cancelled idle");
      assert.ok(!agent.updates().some((line) => line.endsWith(":queued")), "the waiting prompt was never inserted");
    } finally {
      await agent.close();
    }
  });
});
