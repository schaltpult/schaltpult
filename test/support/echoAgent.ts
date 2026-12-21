// A small ACP v2 echo agent for looking at the chat and message UI through the
// real client. Raw NDJSON over stdio, no SDK import:
//   node dist-test/test/support/echoAgent.js   (built by scripts/tsc-test.mjs)
//   node test/support/echoAgent.ts             (Node 22.18+ strips the types)
//
// One prompt is one turn. What the turn does depends on the first word:
//   "help"         replies with every command as one markdown table
//   "error …"      starts, then ends with an error whose message is the rest of
//                  the input ("<agent> reported an error." with that detail)
//   "refuse …"     is rejected before insertion (-32602) with the rest of the
//                  input as the detail ("<agent> rejected the request.")
//   "notice …"     an info message in the Messages bar for 8 s; no reply row
//   "warn …"       the same as a warning
//   "stop …"       ends with that stop reason: a warning row and a warning message
//   anything else  streams back as one agent message, then the turn ends
// A bare "error", "refuse", "notice", "warn" or "stop" sends a fixed default.
// The keyword is a whole word (any case) and a ":" right after it is dropped:
// "error: disk full" reports "disk full", while "errors happen" is echoed.
// The first turn of every new session opens with the command list (the `help`
// reply), so it is in the chat before the first reply. It is the earliest
// possible moment: the client creates the session with the first prompt.
//
// The turns of one session run one at a time, in arrival order; a prompt that
// arrives during a turn is answered once that turn has ended. session/cancel
// rejects every prompt still waiting (-32800) and ends the running turn as
// cancelled. Sessions and transcripts live in this process only, so a resume
// from a new process answers "session not found".
//
// ECHO_AGENT_DELAY_MS (default 20) is the pause between two streamed chunks.

import { createInterface } from "node:readline";

/** The error of a bare "error" or "refuse": nothing followed the keyword. */
const DEFAULT_DETAIL = "simulated error with no detail (type `error: <text>` to send one)";
/** The title of a bare "notice" or "warn". */
const DEFAULT_TITLE = "a notice with no text (type `notice: <text>` to send one)";
/** The stop reason of a bare "stop". */
const DEFAULT_STOP_REASON = "simulated_stop";
const CHUNK_CHARS = 24;
const CHUNK_DELAY_MS = millisFromEnv("ECHO_AGENT_DELAY_MS", 20);
const FIRST_CHUNK_DELAY_MS = 40;
/** Long enough to see the running state before a turn ends without a reply. */
const TURN_END_DELAY_MS = 150;

/** The reply to "help": every command, as one markdown table. */
const HELP = [
  "## Echo agent commands",
  "",
  "The first word of your message is the command. A `:` after it is optional.",
  "",
  "| You type | What happens |",
  "| --- | --- |",
  "| `help` | This list, as a normal reply. |",
  "| `error: <text>` | The turn starts, then ends with an error. `<text>` is the detail. |",
  "| `refuse: <text>` | Refused before any turn runs. `<text>` is the detail. |",
  "| `notice: <text>` | An info message in Messages for 8 seconds. No reply row. |",
  "| `warn: <text>` | A warning message in Messages for 8 seconds. No reply row. |",
  "| `stop: <reason>` | The turn ends with that stop reason: a warning row and a warning message. |",
  "| anything else | Your text streams back as a normal reply. |",
].join("\n");

const KEYWORD = /^(error|refuse|notice|warn|stop|help)\b\s*:?\s*/i;

type Intent =
  | { kind: "echo" }
  | { kind: "error" | "refuse"; detail: string }
  | { kind: "notice"; severity: "info" | "warning"; title: string }
  | { kind: "stop"; reason: string }
  | { kind: "help" };

type TranscriptEntry =
  | { kind: "user"; messageId: string; text: string }
  // `whole`: sent as one message, never split into streamed pieces.
  | { kind: "agent"; messageId: string; text: string; whole?: boolean };

/** One accepted prompt: waiting for its turn, or running it. */
type Job = {
  messageId: string;
  replyId: string;
  text: string;
  cancelled: boolean;
  /** Settles the prompt handler: resolved when the turn starts, rejected when the wait is cancelled. */
  started: Promise<void>;
  start(): void;
  refuseWaiting(): void;
};

type Session = {
  id: string;
  cwd: string;
  title: string;
  updatedAt: string;
  /** Set once the opening command list was sent. */
  opened: boolean;
  transcript: TranscriptEntry[];
  queue: Job[];
  active: Job | undefined;
};

function millisFromEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined) return fallback;
  const value = Number(raw);
  return Number.isInteger(value) && value >= 0 && value <= 60_000 ? value : fallback;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function textOf(blocks: unknown): string {
  if (!Array.isArray(blocks)) return "";
  return blocks
    .map((block) => (isRecord(block) && block.type === "text" && typeof block.text === "string" ? block.text : ""))
    .join("");
}

// Plain fields, not constructor parameter properties: those are not erasable
// syntax, so the source would not run under Node's type stripping.
class RpcError extends Error {
  readonly code: number;
  readonly data: unknown;

  constructor(code: number, message: string, data?: unknown) {
    super(message);
    this.code = code;
    this.data = data;
  }
}

/** What a prompt asks for: the first word decides, the rest is the text it carries. */
function intentOf(text: string): Intent {
  const trimmed = text.trimStart();
  const match = KEYWORD.exec(trimmed);
  if (match === null) return { kind: "echo" };
  const kind = match[1].toLowerCase();
  const rest = trimmed.slice(match[0].length).trim();
  switch (kind) {
    case "error":
    case "refuse":
      return { kind, detail: rest === "" ? DEFAULT_DETAIL : rest };
    case "notice":
    case "warn":
      return {
        kind: "notice",
        severity: kind === "warn" ? "warning" : "info",
        title: rest === "" ? DEFAULT_TITLE : rest,
      };
    case "stop":
      return { kind: "stop", reason: rest === "" ? DEFAULT_STOP_REASON : rest };
    default:
      return { kind: "help" };
  }
}

/** The text in pieces of at most CHUNK_CHARS, cut after a space when there is one. */
function chunksOf(text: string): string[] {
  const chunks: string[] = [];
  let rest = text;
  while (rest.length > CHUNK_CHARS) {
    const space = rest.slice(0, CHUNK_CHARS + 1).lastIndexOf(" ");
    const cut = space < 0 ? CHUNK_CHARS : space + 1;
    chunks.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  if (rest !== "") chunks.push(rest);
  return chunks;
}

function titleOf(text: string): string {
  return text.split("\n")[0].trim().slice(0, 60);
}

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const write = (message: unknown): void => {
  process.stdout.write(`${JSON.stringify(message)}\n`);
};
const reply = (id: unknown, result: unknown): void => write({ jsonrpc: "2.0", id, result });
const fail = (id: unknown, error: RpcError): void =>
  write({
    jsonrpc: "2.0",
    id,
    error: { code: error.code, message: error.message, ...(error.data === undefined ? {} : { data: error.data }) },
  });
const update = (sessionId: string, value: Record<string, unknown>): void =>
  write({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update: value } });
const state = (sessionId: string, name: "running" | "idle", stopReason?: string, error?: unknown): void =>
  update(sessionId, {
    sessionUpdate: "state_update",
    state: name,
    ...(stopReason === undefined ? {} : { stopReason }),
    ...(error === undefined ? {} : { error }),
  });
const chunk = (sessionId: string, messageId: string, text: string): void =>
  update(sessionId, { sessionUpdate: "agent_message_chunk", messageId, content: { type: "text", text } });
const userMessage = (sessionId: string, messageId: string, text: string): void => {
  // The primer opens the message; the chunk carries its text.
  update(sessionId, { sessionUpdate: "user_message", messageId, content: [] });
  update(sessionId, { sessionUpdate: "user_message_chunk", messageId, content: { type: "text", text } });
};

const sessions = new Map<string, Session>();
/** idempotencyKey → the messageId it was inserted under. */
const insertedByKey = new Map<string, string>();
let sessionSeq = 0;
let messageSeq = 0;

function sessionOf(sessionId: unknown): Session {
  const session = typeof sessionId === "string" ? sessions.get(sessionId) : undefined;
  if (session === undefined) throw new RpcError(-32002, "session not found", { sessionId });
  return session;
}

function makeJob(text: string): Job {
  let start!: () => void;
  let refuseWaiting!: (error: unknown) => void;
  const started = new Promise<void>((resolve, reject) => {
    start = resolve;
    refuseWaiting = reject;
  });
  messageSeq += 1;
  return {
    messageId: `user-${messageSeq}`,
    replyId: `agent-${messageSeq}`,
    text,
    cancelled: false,
    started,
    start,
    refuseWaiting: () => refuseWaiting(new RpcError(-32800, "prompt cancelled before insertion")),
  };
}

/** Start the next prompt of a session when none is running. */
function pump(session: Session): void {
  if (session.active !== undefined || session.queue.length === 0) return;
  const job = session.queue.shift()!;
  session.active = job;
  job.start();
  // The prompt response acknowledges insertion; the live echo and the turn follow it.
  setImmediate(() => {
    void runTurn(session, job);
  });
}

async function runTurn(session: Session, job: Job): Promise<void> {
  try {
    const intent = intentOf(job.text);
    update(session.id, { sessionUpdate: "user_message", messageId: job.messageId, content: [{ type: "text", text: job.text }] });
    session.transcript.push({ kind: "user", messageId: job.messageId, text: job.text });
    state(session.id, "running");
    // A new session opens with the command list, once; `help` already is that list.
    const open = !session.opened;
    session.opened = true;
    if (open && intent.kind !== "help") {
      const introId = `help-${session.id}`;
      chunk(session.id, introId, HELP);
      session.transcript.push({ kind: "agent", messageId: introId, text: HELP, whole: true });
      await pause(CHUNK_DELAY_MS);
    }
    if (intent.kind === "error") {
      await pause(TURN_END_DELAY_MS);
      if (job.cancelled) state(session.id, "idle", "cancelled");
      else state(session.id, "idle", "error", { code: -32603, message: intent.detail });
      return;
    }
    if (intent.kind === "notice") {
      await pause(TURN_END_DELAY_MS);
      if (!job.cancelled) {
        update(session.id, { sessionUpdate: "notice", severity: intent.severity, title: intent.title });
      }
      state(session.id, "idle", job.cancelled ? "cancelled" : "end_turn");
      return;
    }
    if (intent.kind === "stop") {
      await pause(TURN_END_DELAY_MS);
      state(session.id, "idle", job.cancelled ? "cancelled" : intent.reason);
      return;
    }
    let sent = "";
    // The help reply is one piece, so the table renders whole; everything else streams.
    const chunks = intent.kind === "help" ? [HELP] : chunksOf(job.text);
    for (let index = 0; index < chunks.length && !job.cancelled; index++) {
      await pause(index === 0 ? FIRST_CHUNK_DELAY_MS : CHUNK_DELAY_MS);
      if (job.cancelled) break;
      sent += chunks[index];
      chunk(session.id, job.replyId, chunks[index]);
    }
    if (sent !== "") {
      session.transcript.push({
        kind: "agent",
        messageId: job.replyId,
        text: sent,
        // The command list is one message live and on replay.
        ...(intent.kind === "help" ? { whole: true } : {}),
      });
    }
    state(session.id, "idle", job.cancelled ? "cancelled" : "end_turn");
  } finally {
    session.updatedAt = new Date().toISOString();
    session.active = undefined;
    pump(session);
  }
}

function cancel(sessionId: unknown): void {
  const session = typeof sessionId === "string" ? sessions.get(sessionId) : undefined;
  if (session === undefined) return;
  for (const job of session.queue.splice(0)) job.refuseWaiting();
  if (session.active !== undefined) session.active.cancelled = true;
}

async function prompt(params: Record<string, unknown>): Promise<unknown> {
  const session = sessionOf(params.sessionId);
  const text = textOf(params.prompt);
  const intent = intentOf(text);
  // Rejected before insertion: no user_message update, no running state.
  if (intent.kind === "refuse") throw new RpcError(-32602, intent.detail);
  // A repeated key is the same submission: the original id, and no new work.
  const key = params.idempotencyKey;
  if (typeof key === "string" && insertedByKey.has(key)) return { messageId: insertedByKey.get(key)! };
  const job = makeJob(text);
  session.queue.push(job);
  pump(session);
  await job.started;
  if (typeof key === "string") insertedByKey.set(key, job.messageId);
  if (session.title === "") session.title = titleOf(text);
  return { messageId: job.messageId };
}

async function resume(params: Record<string, unknown>): Promise<unknown> {
  const session = sessionOf(params.sessionId);
  const replayFrom = params.replayFrom;
  if (isRecord(replayFrom) && replayFrom.type === "start") {
    for (const entry of session.transcript) {
      if (entry.kind === "user") userMessage(session.id, entry.messageId, entry.text);
      else if (entry.whole === true) chunk(session.id, entry.messageId, entry.text);
      else for (const piece of chunksOf(entry.text)) chunk(session.id, entry.messageId, piece);
    }
    update(session.id, { sessionUpdate: "replay_complete" });
  }
  // Current state after the replay, before the response.
  if (session.active === undefined) state(session.id, "idle", "end_turn");
  else state(session.id, "running");
  return {};
}

async function handle(method: string, params: Record<string, unknown>): Promise<unknown> {
  switch (method) {
    case "initialize":
      return {
        protocolVersion: 2,
        info: { name: "echo-agent", title: "ACP v2 echo agent", version: "1" },
        // The baseline session methods and text prompts; nothing else is advertised.
        capabilities: { session: { prompt: {} } },
        authMethods: [],
      };
    case "session/new": {
      sessionSeq += 1;
      const session: Session = {
        id: `echo-session-${sessionSeq}`,
        cwd: typeof params.cwd === "string" ? params.cwd : process.cwd(),
        title: "",
        updatedAt: new Date().toISOString(),
        opened: false,
        transcript: [],
        queue: [],
        active: undefined,
      };
      sessions.set(session.id, session);
      return { sessionId: session.id };
    }
    case "session/list":
      return {
        sessions: [...sessions.values()]
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
          .map((session) => ({
            sessionId: session.id,
            cwd: session.cwd,
            updatedAt: session.updatedAt,
            ...(session.title === "" ? {} : { title: session.title }),
          })),
      };
    case "session/prompt":
      return prompt(params);
    case "session/resume":
      return resume(params);
    case "session/close":
      return {};
    case "session/cancel":
      cancel(params.sessionId);
      return {};
    default:
      throw new RpcError(-32601, `unknown method ${method}`);
  }
}

function toRpc(error: unknown): RpcError {
  return error instanceof RpcError ? error : new RpcError(-32603, String(error));
}

const reader = createInterface({ input: process.stdin });
reader.on("line", (line: string) => {
  if (line.trim() === "") return;
  let message: { id?: unknown; method?: unknown; params?: unknown };
  try {
    message = JSON.parse(line) as typeof message;
  } catch {
    return;
  }
  const { id, method } = message;
  if (typeof method !== "string") return;
  const params = isRecord(message.params) ? message.params : {};
  // Never awaited: a prompt that waits for its turn must not block the reader.
  void handle(method, params).then(
    (result) => {
      if (id !== undefined) reply(id, result);
    },
    (error: unknown) => {
      if (id !== undefined) fail(id, toRpc(error));
    },
  );
});

// A closed transport is the only signal that the client is gone.
process.stdin.once("end", () => process.exit(0));
process.stdin.once("close", () => process.exit(0));
process.stdout.once("error", () => process.exit(0));
