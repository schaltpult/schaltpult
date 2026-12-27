// Scriptable ACP v2 agent (plan V4 task 6). Runs in-process (import
// `createV2Agent`, connect a v2 ClientApp) and as a child process
// (`ACP_V2_AGENT_CHILD=1 node test/support/v2Agent.ts`).
//
// The scenario is selected by the prompt text, so both the mocha harness and
// the browser spec drive the same code:
//   "permission"         tool_call permission subject around requires_action
//   "permission-command" command permission subject
//   "permission-none"    no permission subject
//   "rule-request {..}"  a permission whose subject is the given JSON
//   "tools"              tool upsert + content chunks
//   "toolchunks"         tool content chunks that accumulate
//   "plans"              two item plans, one replaced, one removed, markdown
//   "diffs"              modify patch + delete + binary diffs
//   "replace"            whole-message replacement after streamed chunks
//   "background"         idle state carrying a non-empty background list
//   "background-list"    idle with a stoppable terminal and a waiting tool call
//   "terminal"           display terminal: command, chunks, exit 0
//   "terminal-cancel"    cancellable terminal; exits by signal on terminal/cancel
//   "tool-cancel"        cancellable tool call; final cancelled on tool_call/cancel
//   "subagents"          announces a child, child streams, child permission, both idle
//   "subagents-hold"     announces a running child that waits for its own session/cancel
//   "subagents-parent-cancel"
//                        announces a child with a pending request; the ROOT cancel
//                        makes the agent report the child idle(cancelled) first
//   "cancel-held"        never inserted; -32800 on cancel, idle(cancelled)
//   "cancel-inserted"    inserted, then running until cancel → idle(cancelled)
//   "error-after"        inserted, then idle(error) with details
//   "error-generic"      inserted, then idle(error) with a generic -32603 detail
//   "usage-limit"        inserted, then idle(error -32003) that resets in two hours
//   "usage-limit-unknown" the same without a reset time
//   "notice-update"      two `notice` updates (one unknown severity), then idle(end_turn)
//   "subagents-error"    a child whose own turn ends idle(error), then the root idle(end_turn)
//   "reject"             pre-insertion -32602 rejection (no user_message)
//   "echo-before"        user_message precedes the prompt response
//   "echo-after"         user_message follows the prompt response
//   "slow"               running → one chunk → release gate → idle
//   "drop-response"      inserts, then loses the response (child: exits)
//   "bad-response"       inserts, then answers with an unusable result
//   anything else        running → agent chunks → idle(end_turn)
//
// Spec ordering followed here: the prompt response acknowledges insertion
// (never completion), idle follows the final updates, and resume ends replay
// with replay_complete before the current-state snapshot and the response.

import { Readable, Writable } from "node:stream";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import {
  agent,
  methods,
  ndJsonStream,
  RequestError,
  type AgentApp,
  type AgentConnection,
  type AgentContext,
  type AvailableCommand,
  type ContentBlock,
  type PermissionOption,
  type RequestPermissionSubject,
  type SessionConfigOption,
  type SessionOptionsRequest,
  type SessionOptionsResponse,
  type SessionUpdate,
  type ToolCallUpdate,
  type Stream,
} from "@agentclientprotocol/sdk/experimental/v2/unstable";

export type V2AgentReceived = {
  initialize: unknown[];
  newSession: unknown[];
  prompt: Array<{ sessionId: string; text: string; prompt: ContentBlock[]; idempotencyKey?: string }>;
  resume: unknown[];
  list: unknown[];
  sessionOptions: unknown[];
  cancel: Array<{ sessionId: string }>;
  login: unknown[];
  terminalCancel: Array<{ sessionId?: string; terminalId?: string }>;
  toolCancel: Array<{ sessionId?: string; toolCallId?: string }>;
};

export type V2SentUpdate = { sessionId: string; update: SessionUpdate };

/** A child announced by the fake agent (V7 scenarios + resume replay). */
export type V2ChildRecord = { childSessionId: string; title: string; description: string };

export type V2Agent = {
  app: AgentApp;
  received: V2AgentReceived;
  updates: V2SentUpdate[];
  sessions: string[];
  /** Resolve a held cancellable terminal/tool call from its cancel handler. */
  releaseTerminal(terminalId: string, signal?: string): boolean;
  releaseTool(toolCallId: string): boolean;
  /** Hold the next session/resume response; the returned function releases it. */
  holdResume(): () => void;
  /** Release the next `slow` work gate. */
  releaseSlow(): boolean;
  /** The child announced for a root session, if any. */
  childOf(rootSessionId: string): V2ChildRecord | undefined;
  /** Connect a transport stream (child mode) and remember the connection. */
  connect(stream: Stream): AgentConnection;
};

export type V2AgentOptions = {
  /** Advertise auth methods + implement auth/login (default true). */
  auth?: boolean;
  /** Also advertise `auth.status`, start signed out and report every change. */
  authStatus?: boolean;
  /** List no method; signed in exactly when this file exists (a login outside the client). */
  authFile?: string;
  /** Advertised title of the listed history session (default "V2 Earlier"). */
  historyTitle?: string;
  /** `drop-response` transport loss. Default: exit the child process. */
  onDropResponse?: () => void;
  /** Advertise `session.options` and serve `session/options`. */
  /** Advertise `session.fork`, answer it and `session/rewind`, and replay cursors. */
  fork?: boolean;
  sessionOptionsCapability?: boolean;
  sessionOptions?: (params: SessionOptionsRequest) => SessionOptionsResponse | Promise<SessionOptionsResponse>;
};

type Work = {
  cancelled: boolean;
  /** Resolves when session/cancel arrives. */
  waitCancel: Promise<void>;
  cancel(): void;
};

/** V9 (D6): one prompt held until the current foreground work reports idle. */
type HeldPrompt = {
  text: string;
  messageId: string;
  scenario: string;
  client: AgentContext;
  resolve(messageId: string): void;
  reject(error: unknown): void;
};

const textOf = (blocks: readonly ContentBlock[]): string =>
  blocks.map((block) => (block.type === "text" && typeof block.text === "string" ? block.text : "")).join("");

const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

function scenarioOf(text: string): string {
  // First, and as written: it carries paths.
  if (text.includes("rule-request ")) return text.slice(text.indexOf("rule-request "));
  const value = text.toLowerCase();
  if (value.includes("drop-response")) return "drop-response";
  if (value.includes("bad-response")) return "bad-response";
  if (value.includes("slow")) return "slow";
  if (value.includes("subagents-error")) return "subagents-error";
  if (value.includes("notice-update")) return "notice-update";
  if (value.includes("usage-limit-unknown")) return "usage-limit-unknown";
  if (value.includes("usage-limit")) return "usage-limit";
  if (value.includes("error-generic")) return "error-generic";
  if (value.includes("subagents-parent-cancel")) return "subagents-parent-cancel";
  if (value.includes("subagents-hold")) return "subagents-hold";
  if (value.includes("subagents")) return "subagents";
  if (value.includes("permission-command")) return "permission-command";
  if (value.includes("permission-none")) return "permission-none";
  if (value.includes("permission")) return "permission";
  if (value.includes("terminal-cancel")) return "terminal-cancel";
  if (value.includes("terminal")) return "terminal";
  if (value.includes("tool-cancel")) return "tool-cancel";
  if (value.includes("cancel-held") || value.includes("please hold")) return "cancel-held";
  if (value.includes("cancel") || value.includes("please stop")) return "cancel-inserted";
  if (value.includes("agent-work")) return "agent-work";
  if (value.includes("toolchunks")) return "toolchunks";
  if (value.includes("plans")) return "plans";
  if (value.includes("two files")) return "diffs-two-files";
  if (value.includes("diffs")) return "diffs";
  if (value.includes("replace")) return "replace";
  if (value.includes("background-list")) return "background-list";
  if (value.includes("background")) return "background";
  if (value.includes("tools")) return "tools";
  if (value.includes("error-after")) return "error-after";
  if (value.includes("reject")) return "reject";
  if (value.includes("echo-rename-before")) return "echo-rename-before";
  if (value.includes("echo-rename-after")) return "echo-rename-after";
  if (value.includes("echo-before")) return "echo-before";
  if (value.includes("echo-chunks")) return "echo-chunks";
  return "echo-after";
}

export function createV2Agent(options: V2AgentOptions = {}): V2Agent {
  const received: V2AgentReceived = { initialize: [], newSession: [], prompt: [], resume: [], list: [], sessionOptions: [], cancel: [], login: [], terminalCancel: [], toolCancel: [] };
  const updates: V2SentUpdate[] = [];
  const sessions: string[] = [];
  /** Held item cancel waiters: the agent confirms cancellation with a concrete
   *  update, never with the (accept-only) response. */
  const terminalWaiters = new Map<string, (signal: string) => void>();
  const toolWaiters = new Map<string, () => void>();
  const retainedUserMessage = new Map<string, string>();
  let forkSeq = 0;
  const forkCursor = (client: AgentContext, sessionId: string, type: string, messageId: string, position: string): Promise<void> =>
    send(client, sessionId, {
      sessionUpdate: "cursor_update", cursorId: `${position}-${messageId}`,
      capabilities: { fork: {}, ...(position === "before" ? { rewind: {} } : {}) }, anchor: { type, messageId, position },
    } as unknown as SessionUpdate);
  const children = new Map<string, V2ChildRecord>();
  const work = new Map<string, Work>();
  /** V9 (D6): prompts the agent holds while foreground work is active. */
  const held = new Map<string, HeldPrompt[]>();
  /** V9 (D6c): insertion by idempotency key, across connections/restarts. */
  const keyedMessageId = new Map<string, string>();
  const keyedPending = new Map<string, Promise<string>>();
  const slowGates: Array<() => void> = [];
  const insertionLog = process.env.V2_INSERTION_LOG;
  const logInsertion = (messageId: string, text: string): void => {
    if (insertionLog === undefined) return;
    try {
      appendFileSync(insertionLog, `${messageId}\t${text}\n`);
    } catch {
      // The log is evidence only; a failure never changes the fake's behavior.
    }
  };
  const keyFile = process.env.V2_KEY_FILE;
  if (keyFile !== undefined && existsSync(keyFile)) {
    try {
      const raw: unknown = JSON.parse(readFileSync(keyFile, "utf8"));
      if (raw !== null && typeof raw === "object" && !Array.isArray(raw)) {
        for (const [key, value] of Object.entries(raw)) {
          if (typeof value === "string") keyedMessageId.set(key, value);
        }
      }
    } catch {
      // A truncated key file is a new process with no keys.
    }
  }
  const persistKey = (key: string, messageId: string): void => {
    keyedMessageId.set(key, messageId);
    if (keyFile === undefined) return;
    try {
      writeFileSync(keyFile, JSON.stringify(Object.fromEntries(keyedMessageId)));
    } catch {
      // A read-only key file makes the fake a fresh process, never a crash.
    }
  };
  let sessionSeq = 0;
  let messageSeq = 0;
  let authenticated = options.auth !== true;
  let connection: AgentConnection | undefined;
  let resumeGate: Promise<void> | undefined;
  let releaseResumeGate: (() => void) | undefined;

  const childFor = (rootSessionId: string): V2ChildRecord => {
    let child = children.get(rootSessionId);
    if (child === undefined) {
      child = {
        childSessionId: `v2-child-${rootSessionId}`,
        title: "Researcher",
        description: "Investigates the workspace",
      };
      children.set(rootSessionId, child);
    }
    return child;
  };

  const send = async (client: AgentContext, sessionId: string, update: SessionUpdate): Promise<void> => {
    updates.push({ sessionId, update });
    await client.notify(methods.client.session.update, { sessionId, update });
  };
  const background = (client: AgentContext, sessionId: string, update: SessionUpdate): void => {
    updates.push({ sessionId, update });
    void client.notify(methods.client.session.update, { sessionId, update }).catch(() => {});
  };
  const stateUpdate = (
    client: AgentContext,
    sessionId: string,
    state: "running" | "idle" | "requires_action",
    stopReason?: string,
    error?: unknown,
    background?: readonly unknown[],
  ): Promise<void> => {
    const sent = send(client, sessionId, {
      sessionUpdate: "state_update",
      state,
      ...(stopReason !== undefined ? { stopReason } : {}),
      ...(error !== undefined ? { error } : {}),
      ...(background !== undefined ? { background } : {}),
    } as unknown as SessionUpdate);
    // V9 (D6): an idle boundary inserts the next held prompt after the
    // ending work's entry has been cleared (`endWork` runs before this).
    if (state === "idle") {
      void sent.then(() => setImmediate(() => { void flushHeld(sessionId); }));
    }
    return sent;
  };
  const userMessage = (client: AgentContext, sessionId: string, messageId: string, text: string): Promise<void> =>
    send(client, sessionId, {
      sessionUpdate: "user_message",
      messageId,
      content: [{ type: "text", text }],
    } as unknown as SessionUpdate);
  const agentChunk = (client: AgentContext, sessionId: string, messageId: string, text: string): Promise<void> =>
    send(client, sessionId, {
      sessionUpdate: "agent_message_chunk",
      messageId,
      content: { type: "text", text },
    } as unknown as SessionUpdate);
  const agentMessage = (client: AgentContext, sessionId: string, messageId: string, text: string): Promise<void> =>
    send(client, sessionId, {
      sessionUpdate: "agent_message",
      messageId,
      content: [{ type: "text", text }],
    } as unknown as SessionUpdate);
  const toolContentChunk = (client: AgentContext, sessionId: string, toolCallId: string, text: string): Promise<void> =>
    send(client, sessionId, {
      sessionUpdate: "tool_call_content_chunk",
      toolCallId,
      content: { type: "content", content: { type: "text", text } },
    } as unknown as SessionUpdate);
  const planUpdate = (client: AgentContext, sessionId: string, plan: unknown): Promise<void> =>
    send(client, sessionId, { sessionUpdate: "plan_update", plan } as unknown as SessionUpdate);
  const childState = (
    client: AgentContext,
    childSessionId: string,
    state: "running" | "idle" | "requires_action",
    stopReason?: string,
    error?: unknown,
  ): Promise<void> =>
    send(client, childSessionId, {
      sessionUpdate: "state_update",
      state,
      ...(stopReason !== undefined ? { stopReason } : {}),
      ...(error !== undefined ? { error } : {}),
    } as unknown as SessionUpdate);
  const childChunk = (client: AgentContext, childSessionId: string, messageId: string, text: string): Promise<void> =>
    send(client, childSessionId, {
      sessionUpdate: "agent_message_chunk",
      messageId,
      content: { type: "text", text },
    } as unknown as SessionUpdate);
  const announceChild = (
    client: AgentContext,
    rootSessionId: string,
    child: V2ChildRecord,
    extra: Record<string, unknown> = {},
  ): Promise<void> =>
    send(client, rootSessionId, {
      sessionUpdate: "subagent_update",
      sessionId: child.childSessionId,
      title: child.title,
      description: child.description,
      ...extra,
    } as unknown as SessionUpdate);

  const configOptions: SessionConfigOption[] = [
    {
      configId: "mode",
      name: "Session Mode",
      category: "mode",
      type: "select",
      currentValue: "ask",
      options: [{ value: "ask", name: "Ask" }, { value: "code", name: "Code" }],
    },
    {
      configId: "verbose",
      name: "Verbose",
      type: "boolean",
      currentValue: false,
    },
  ];
  const availableCommands: AvailableCommand[] = [{ type: "command", name: "test", description: "Run the tests" }];

  const beginWork = (sessionId: string): Work => {
    let cancel!: () => void;
    const waitCancel = new Promise<void>((resolve) => { cancel = resolve; });
    const entry: Work = { cancelled: false, waitCancel, cancel: () => { entry.cancelled = true; cancel(); } };
    work.set(sessionId, entry);
    return entry;
  };
  const endWork = (sessionId: string, entry: Work): void => {
    if (work.get(sessionId) === entry) work.delete(sessionId);
  };

  /** V9 (D6): insert the next held prompt after an idle and start its work;
   * that work's own idle flushes the one after it. One at a time, in order. */
  async function flushHeld(sessionId: string): Promise<void> {
    const queue = held.get(sessionId);
    if (queue === undefined || queue.length === 0) return;
    if (work.has(sessionId)) return;
    const next = queue.shift()!;
    if (queue.length === 0) held.delete(sessionId);
    logInsertion(next.messageId, next.text);
    await userMessage(next.client, sessionId, next.messageId, next.text);
    next.resolve(next.messageId);
    const entry = beginWork(sessionId);
    void runWork(next.client, sessionId, next.scenario, entry, next.text).catch(() => endWork(sessionId, entry));
  }
  /** V9 (D6b): Stop/close answers every held prompt with -32800. */
  function rejectHeld(sessionId: string | undefined): void {
    if (sessionId === undefined) return;
    const queue = held.get(sessionId);
    if (queue === undefined) return;
    held.delete(sessionId);
    for (const item of queue) item.reject(new RequestError(-32800, "prompt cancelled before insertion"));
  }

  const runPermission = async (client: AgentContext, sessionId: string, scenario: string, entry: Work): Promise<void> => {
    const toolCall: ToolCallUpdate = {
      toolCallId: "tool-permission",
      title: scenario === "permission-command" ? "Run a command" : "Permission tool",
      kind: scenario === "permission-command" ? "execute" : "read",
      status: "pending",
      ...(scenario === "permission-command" ? {} : { rawInput: { query: "permission" }, locations: [{ path: "/tmp/permission.txt", line: 1 }] }),
    };
    await send(client, sessionId, { sessionUpdate: "tool_call_update", ...toolCall } as unknown as SessionUpdate);
    await stateUpdate(client, sessionId, "requires_action");
    const subject: RequestPermissionSubject | undefined = scenario === "permission-none"
      ? undefined
      : scenario === "permission-command"
        ? { type: "command", command: "echo permission", cwd: "/tmp", toolCallId: "tool-permission" }
        : { type: "tool_call", toolCall };
    const options: PermissionOption[] = [
      { optionId: "allow", name: "Allow", kind: "allow_once" },
      { optionId: "reject", name: "Reject", kind: "reject_once" },
    ];
    const answer = await client.request(methods.client.session.requestPermission, {
      sessionId,
      title: scenario === "permission-none" ? "Generic permission" : "Smoke permission",
      description: "The agent wants to continue.",
      ...(subject !== undefined ? { subject } : {}),
      options,
    });
    if (entry.cancelled) return;
    await stateUpdate(client, sessionId, "running");
    const outcome = (answer as { outcome?: { outcome?: string; optionId?: string } }).outcome;
    if (outcome?.outcome === "selected" && outcome.optionId === "allow") {
      await send(client, sessionId, { sessionUpdate: "tool_call_update", toolCallId: "tool-permission", status: "completed", content: [{ type: "content", content: { type: "text", text: "allowed" } }] } as unknown as SessionUpdate);
      await agentChunk(client, sessionId, `agent-${messageSeq}`, "Permission granted. Done.");
      await stateUpdate(client, sessionId, "idle", "end_turn");
    } else {
      await send(client, sessionId, { sessionUpdate: "tool_call_update", toolCallId: "tool-permission", status: "cancelled" } as unknown as SessionUpdate);
      await agentChunk(client, sessionId, `agent-${messageSeq}`, "Permission declined. Done.");
      await stateUpdate(client, sessionId, "idle", "end_turn");
    }
    endWork(sessionId, entry);
  };

  const runWork = async (client: AgentContext, sessionId: string, scenario: string, entry: Work, userText: string): Promise<void> => {
    if (scenario === "reject") {
      throw new RequestError(-32602, "prompt rejected before insertion");
    }
    if (scenario === "error-after") {
      await stateUpdate(client, sessionId, "running");
      await agentChunk(client, sessionId, `agent-${messageSeq}`, "working then failing");
      await stateUpdate(client, sessionId, "idle", "error", { code: -32000, message: "the work failed" });
      endWork(sessionId, entry);
      return;
    }
    if (scenario === "error-generic") {
      await stateUpdate(client, sessionId, "running");
      await stateUpdate(client, sessionId, "idle", "error", { code: -32603, message: "rate limit exceeded, retry in 20s" });
      endWork(sessionId, entry);
      return;
    }
    if (scenario === "usage-limit" || scenario === "usage-limit-unknown") {
      await stateUpdate(client, sessionId, "running");
      await agentChunk(client, sessionId, `agent-${messageSeq}`, "half of the work");
      const data = scenario === "usage-limit" ? { data: { poolId: "plan", meterId: "five_hour", resetsAt: new Date(Date.now() + 2 * 3_600_000).toISOString() } } : {};
      await stateUpdate(client, sessionId, "idle", "error", { code: -32003, message: "5-hour limit reached", ...data });
      endWork(sessionId, entry);
      return;
    }
    if (scenario === "notice-update") {
      await stateUpdate(client, sessionId, "running");
      await send(client, sessionId, {
        sessionUpdate: "notice",
        severity: "warning",
        title: "MCP server unavailable",
        description: "Continuing without it.",
      } as unknown as SessionUpdate);
      await send(client, sessionId, { sessionUpdate: "notice", severity: "mystery", title: "Heads up" } as unknown as SessionUpdate);
      await agentChunk(client, sessionId, `agent-${messageSeq}`, "Noticed.");
      await stateUpdate(client, sessionId, "idle", "end_turn");
      endWork(sessionId, entry);
      return;
    }
    if (scenario === "subagents-error") {
      const child = childFor(sessionId);
      await stateUpdate(client, sessionId, "running");
      await announceChild(client, sessionId, child, { capabilities: { cancel: {} }, state: { state: "running" } });
      await childState(client, child.childSessionId, "running");
      await childState(client, child.childSessionId, "idle", "error", { code: -32603, message: "child exploded" });
      await stateUpdate(client, sessionId, "idle", "end_turn");
      endWork(sessionId, entry);
      return;
    }
    if (scenario.startsWith("rule-request ")) {
      // The whole subject is the test's: what an "always allow" rule compares.
      await stateUpdate(client, sessionId, "requires_action");
      const answer = await client.request(methods.client.session.requestPermission, {
        sessionId, title: "Rule request", subject: JSON.parse(scenario.slice("rule-request ".length)) as RequestPermissionSubject,
        options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }, { optionId: "reject", name: "Reject", kind: "reject_once" }],
      });
      if (entry.cancelled) return;
      await stateUpdate(client, sessionId, "running");
      const { outcome } = answer as { outcome?: { outcome?: string } };
      await agentChunk(client, sessionId, `agent-${messageSeq}`, `Rule answer: ${outcome?.outcome}`);
      await stateUpdate(client, sessionId, "idle");
      endWork(sessionId, entry);
      return;
    }
    if (scenario === "permission" || scenario === "permission-command" || scenario === "permission-none") {
      await stateUpdate(client, sessionId, "running");
      await runPermission(client, sessionId, scenario, entry);
      return;
    }
    if (scenario === "subagents" || scenario === "subagents-hold" || scenario === "subagents-parent-cancel") {
      const child = childFor(sessionId);
      await stateUpdate(client, sessionId, "running");
      // Replayable association + a current snapshot, exactly like a live agent.
      await announceChild(client, sessionId, child, {
        capabilities: { cancel: {} },
        state: { state: "running" },
      });
      await childState(client, child.childSessionId, "running");
      await childChunk(client, child.childSessionId, `child-${messageSeq}`, "child research");
      // A directed message in both transcripts (the enclosing session is the
      // view; participants are root → child).
      await send(client, sessionId, {
        sessionUpdate: "session_message",
        messageId: `dm-root-${messageSeq}`,
        senderSessionId: sessionId,
        recipientSessionId: child.childSessionId,
        content: [{ type: "text", text: "Please investigate" }],
      } as unknown as SessionUpdate);
      await send(client, child.childSessionId, {
        sessionUpdate: "session_message",
        messageId: `dm-child-${messageSeq}`,
        senderSessionId: sessionId,
        recipientSessionId: child.childSessionId,
        senderMessageId: `dm-root-${messageSeq}`,
        content: [{ type: "text", text: "Please investigate" }],
      } as unknown as SessionUpdate);

      if (scenario === "subagents-hold") {
        const childWork = beginWork(child.childSessionId);
        await childChunk(client, child.childSessionId, `child-${messageSeq}-working`, "child working");
        await childWork.waitCancel;
        await childChunk(client, child.childSessionId, `child-${messageSeq}-stop`, " child stopped.");
        await childState(client, child.childSessionId, "idle", "cancelled");
        endWork(child.childSessionId, childWork);
        await stateUpdate(client, sessionId, "idle", "end_turn");
        endWork(sessionId, entry);
        return;
      }

      if (scenario === "subagents-parent-cancel") {
        await send(client, child.childSessionId, {
          sessionUpdate: "tool_call_update",
          toolCallId: "child-tool",
          title: "Child tool",
          kind: "read",
          status: "pending",
        } as unknown as SessionUpdate);
        // The client settles this card when the child reports idle(cancelled).
        const pending = client.request(methods.client.session.requestPermission, {
          sessionId: child.childSessionId,
          title: "Child permission",
          description: "The child wants to read a file.",
          options: [
            { optionId: "allow", name: "Allow", kind: "allow_once" },
            { optionId: "reject", name: "Deny", kind: "reject_once" },
          ],
        });
        void pending.catch(() => {});
        const rootWork = beginWork(sessionId);
        await rootWork.waitCancel;
        // The agent decides the child's dependent work stops; the client
        // learns it only from this report.
        await childChunk(client, child.childSessionId, `child-${messageSeq}-stop`, " child stopped.");
        await childState(client, child.childSessionId, "idle", "cancelled");
        await stateUpdate(client, sessionId, "idle", "cancelled");
        endWork(sessionId, rootWork);
        return;
      }

      // subagents: a child permission the test answers, then both sides idle.
      await send(client, child.childSessionId, {
        sessionUpdate: "tool_call_update",
        toolCallId: "child-tool",
        title: "Child tool",
        kind: "read",
        status: "pending",
      } as unknown as SessionUpdate);
      await childState(client, child.childSessionId, "requires_action");
      const answer = await client.request(methods.client.session.requestPermission, {
        sessionId: child.childSessionId,
        title: "Child permission",
        description: "The child wants to read a file.",
        subject: {
          type: "tool_call",
          toolCall: { toolCallId: "child-tool", title: "Child tool", kind: "read", status: "pending" },
        },
        options: [
          { optionId: "allow", name: "Allow", kind: "allow_once" },
          { optionId: "reject", name: "Deny", kind: "reject_once" },
        ],
      });
      await childState(client, child.childSessionId, "running");
      const outcome = (answer as { outcome?: { outcome?: string; optionId?: string } }).outcome;
      const allowed = outcome?.outcome === "selected" && outcome.optionId === "allow";
      await send(client, child.childSessionId, {
        sessionUpdate: "tool_call_update",
        toolCallId: "child-tool",
        status: allowed ? "completed" : "cancelled",
        content: [{ type: "content", content: { type: "text", text: allowed ? "child tool done" : "child tool denied" } }],
      } as unknown as SessionUpdate);
      await childChunk(client, child.childSessionId, `child-${messageSeq}-answer`, "child permission answered");
      await childState(client, child.childSessionId, "idle", "end_turn");
      await stateUpdate(client, sessionId, "idle", "end_turn");
      endWork(sessionId, entry);
      return;
    }
    if (scenario === "tools") {
      await stateUpdate(client, sessionId, "running");
      await agentChunk(client, sessionId, `agent-${messageSeq}`, "Checking the file. ");
      await send(client, sessionId, { sessionUpdate: "tool_call_update", toolCallId: "tool-1", title: "Read file", kind: "read", status: "pending" } as unknown as SessionUpdate);
      await send(client, sessionId, { sessionUpdate: "tool_call_update", toolCallId: "tool-1", status: "in_progress", rawInput: { path: "/tmp/a.txt" } } as unknown as SessionUpdate);
      await send(client, sessionId, { sessionUpdate: "tool_call_content_chunk", toolCallId: "tool-1", content: { type: "content", content: { type: "text", text: "Checked syntax..." } } } as unknown as SessionUpdate);
      await send(client, sessionId, { sessionUpdate: "tool_call_update", toolCallId: "tool-1", status: "completed", content: [{ type: "content", content: { type: "text", text: "File looks good" } }] } as unknown as SessionUpdate);
      await agentChunk(client, sessionId, `agent-${messageSeq}`, "All done.");
      await stateUpdate(client, sessionId, "idle", "end_turn");
      endWork(sessionId, entry);
      return;
    }
    if (scenario === "toolchunks") {
      await stateUpdate(client, sessionId, "running");
      await send(client, sessionId, {
        sessionUpdate: "tool_call_update",
        toolCallId: "tool-chunks",
        title: "Stream tool",
        kind: "execute",
        status: "pending",
      } as unknown as SessionUpdate);
      await toolContentChunk(client, sessionId, "tool-chunks", "chunk one ");
      await toolContentChunk(client, sessionId, "tool-chunks", "chunk two");
      await send(client, sessionId, { sessionUpdate: "tool_call_update", toolCallId: "tool-chunks", status: "completed" } as unknown as SessionUpdate);
      await stateUpdate(client, sessionId, "idle", "end_turn");
      endWork(sessionId, entry);
      return;
    }
    if (scenario === "replace") {
      await stateUpdate(client, sessionId, "running");
      await agentMessage(client, sessionId, "agent-msg-1", "First version.");
      await agentChunk(client, sessionId, "agent-msg-1", " Appended.");
      await agentMessage(client, sessionId, "agent-msg-2", "Second message.");
      await agentMessage(client, sessionId, "agent-msg-1", "Replaced version.");
      await stateUpdate(client, sessionId, "idle", "end_turn");
      endWork(sessionId, entry);
      return;
    }
    if (scenario === "plans") {
      await stateUpdate(client, sessionId, "running");
      await planUpdate(client, sessionId, {
        type: "items",
        planId: "plan-a",
        entries: [{ content: "First step", priority: "high", status: "pending" }],
      });
      await planUpdate(client, sessionId, {
        type: "items",
        planId: "plan-b",
        entries: [
          { content: "Second plan one", priority: "medium", status: "pending" },
          { content: "Second plan two", priority: "low", status: "pending" },
        ],
      });
      await planUpdate(client, sessionId, {
        type: "items",
        planId: "plan-a",
        entries: [{ content: "First step", priority: "high", status: "completed" }],
      });
      await send(client, sessionId, { sessionUpdate: "plan_removed", planId: "plan-b" } as unknown as SessionUpdate);
      await planUpdate(client, sessionId, {
        type: "markdown",
        planId: "plan-md",
        content: "# Notes\n\n- markdown plan",
      });
      await stateUpdate(client, sessionId, "idle", "end_turn");
      endWork(sessionId, entry);
      return;
    }
    if (scenario === "diffs") {
      await stateUpdate(client, sessionId, "running");
      const patchText = [
        "diff --git /w/a.txt /w/a.txt",
        "--- /w/a.txt",
        "+++ /w/a.txt",
        "@@ -1,3 +1,3 @@",
        " {",
        '-  \"debug\": false',
        '+  \"debug\": true',
        " }",
        "",
      ].join("\n");
      await send(client, sessionId, {
        sessionUpdate: "tool_call_update",
        toolCallId: "tool-diffs",
        title: "Apply diff",
        kind: "edit",
        status: "completed",
        content: [
          {
            type: "diff",
            changes: [{ operation: "modify", path: "/w/a.txt", fileType: "text" }],
            patch: { format: "git_patch", text: patchText },
          },
          {
            type: "diff",
            changes: [{ operation: "delete", path: "/w/old.txt", fileType: "text" }],
          },
          {
            type: "diff",
            changes: [{ operation: "modify", path: "/w/logo.png", fileType: "binary", mimeType: "image/png" }],
          },
        ],
      } as unknown as SessionUpdate);
      await stateUpdate(client, sessionId, "idle", "end_turn");
      endWork(sessionId, entry);
      return;
    }
    if (scenario === "diffs-two-files") {
      await stateUpdate(client, sessionId, "running");
      const patch = (name: string): string => [
        `diff --git /w/${name} /w/${name}`,
        `--- /w/${name}`,
        `+++ /w/${name}`,
        "@@ -1 +1 @@",
        "-old line",
        "+new line",
        "",
      ].join("\n");
      await send(client, sessionId, {
        sessionUpdate: "tool_call_update",
        toolCallId: "tool-diffs",
        title: "Apply diff",
        kind: "edit",
        status: "completed",
        content: [
          {
            type: "diff",
            changes: [{ operation: "modify", path: "/w/a.txt", fileType: "text" }],
            patch: { format: "git_patch", text: patch("a.txt") },
          },
          {
            type: "diff",
            changes: [{ operation: "modify", path: "/w/b.txt", fileType: "text" }],
            patch: { format: "git_patch", text: patch("b.txt") },
          },
        ],
      } as unknown as SessionUpdate);
      await stateUpdate(client, sessionId, "idle", "end_turn");
      endWork(sessionId, entry);
      return;
    }
    if (scenario === "background") {
      await stateUpdate(client, sessionId, "running");
      await agentChunk(client, sessionId, `agent-${messageSeq}`, "Background work running.");
      await stateUpdate(client, sessionId, "idle", "end_turn", undefined, [
        { type: "terminal", terminalId: "term-1" },
        { type: "tool_call", toolCallId: "bg-1" },
      ]);
      endWork(sessionId, entry);
      // A repeated idle snapshot is idempotent for the turn but still carries
      // the current background list; the host must publish the empty one.
      setTimeout(() => {
        void stateUpdate(client, sessionId, "idle", "end_turn", undefined, []).catch(() => {});
      }, 2000);
      return;
    }
    if (scenario === "background-list") {
      const watch = { type: "tool_call", toolCallId: "bg-watch" };
      await stateUpdate(client, sessionId, "running");
      await send(client, sessionId, {
        sessionUpdate: "tool_call_update", toolCallId: "bg-server", title: "Start the dev server", kind: "execute",
        status: "completed", content: [{ type: "terminal", terminalId: "bg-term" }],
      } as unknown as SessionUpdate);
      await send(client, sessionId, {
        sessionUpdate: "terminal_update", terminalId: "bg-term", command: "npm run dev", cwd: "/workspace/project",
        capabilities: { cancel: {} },
      } as unknown as SessionUpdate);
      await send(client, sessionId, {
        sessionUpdate: "tool_call_update", toolCallId: "bg-watch", title: "Watch deploy logs", kind: "other",
        status: "pending", capabilities: { cancel: {} },
      } as unknown as SessionUpdate);
      await agentChunk(client, sessionId, `agent-${messageSeq}`, "The dev server is up.");
      const terminalStopped = new Promise<string>((resolve) => { terminalWaiters.set("bg-term", resolve); });
      const toolStopped = new Promise<void>((resolve) => { toolWaiters.set("bg-watch", resolve); });
      await stateUpdate(client, sessionId, "idle", "end_turn", undefined, [{ type: "terminal", terminalId: "bg-term" }, watch]);
      endWork(sessionId, entry);
      void (async () => {
        const signal = await terminalStopped;
        await send(client, sessionId, {
          sessionUpdate: "terminal_update", terminalId: "bg-term", capabilities: null, exitStatus: { signal },
        } as unknown as SessionUpdate);
        await stateUpdate(client, sessionId, "idle", "end_turn", undefined, [watch]);
        await toolStopped;
        await send(client, sessionId, {
          sessionUpdate: "tool_call_update", toolCallId: "bg-watch", capabilities: null, status: "cancelled",
        } as unknown as SessionUpdate);
        await stateUpdate(client, sessionId, "idle", "end_turn", undefined, []);
      })().catch(() => {});
      return;
    }
    if (scenario === "terminal") {
      await stateUpdate(client, sessionId, "running");
      await send(client, sessionId, {
        sessionUpdate: "tool_call_update",
        toolCallId: "tool-terminal",
        title: "Run tests",
        kind: "execute",
        status: "in_progress",
      } as unknown as SessionUpdate);
      await send(client, sessionId, {
        sessionUpdate: "terminal_update",
        terminalId: "term-1",
        command: "cargo test",
        cwd: "/workspace/project",
        capabilities: { cancel: {} },
      } as unknown as SessionUpdate);
      await send(client, sessionId, {
        sessionUpdate: "terminal_output_chunk",
        terminalId: "term-1",
        data: Buffer.from("running 2 tests\r\n").toString("base64"),
      } as unknown as SessionUpdate);
      await send(client, sessionId, {
        sessionUpdate: "terminal_output_chunk",
        terminalId: "term-1",
        // ANSI colour + an OSC title, both stripped by the transcript.
        data: Buffer.from("\u001b]0;cargo test\u0007\u001b[32mtest one ok\u001b[0m\r\n").toString("base64"),
      } as unknown as SessionUpdate);
      await send(client, sessionId, {
        sessionUpdate: "terminal_output_chunk",
        terminalId: "term-1",
        // A lone CR: the partial progress line is replaced, not piled up.
        data: Buffer.from("progress 10%\rprogress 100%\r\n").toString("base64"),
      } as unknown as SessionUpdate);
      await send(client, sessionId, {
        sessionUpdate: "terminal_update",
        terminalId: "term-1",
        capabilities: null,
        exitStatus: { exitCode: 0, signal: null },
      } as unknown as SessionUpdate);
      await send(client, sessionId, {
        sessionUpdate: "tool_call_update",
        toolCallId: "tool-terminal",
        status: "completed",
        content: [{ type: "terminal", terminalId: "term-1" }],
      } as unknown as SessionUpdate);
      await stateUpdate(client, sessionId, "idle", "end_turn");
      endWork(sessionId, entry);
      return;
    }
    if (scenario === "terminal-cancel") {
      await stateUpdate(client, sessionId, "running");
      await send(client, sessionId, {
        sessionUpdate: "tool_call_update",
        toolCallId: "tool-terminal-cancel",
        title: "Run a long command",
        kind: "execute",
        status: "in_progress",
        content: [{ type: "terminal", terminalId: "term-cancel" }],
      } as unknown as SessionUpdate);
      await send(client, sessionId, {
        sessionUpdate: "terminal_update",
        terminalId: "term-cancel",
        command: "sleep 10",
        cwd: "/workspace/project",
        capabilities: { cancel: {} },
        output: { data: Buffer.from("working...\n").toString("base64") },
      } as unknown as SessionUpdate);
      const signal = await new Promise<string>((resolve) => {
        terminalWaiters.set("term-cancel", resolve);
      });
      // Confirmation is the concrete exit status, not the cancel response.
      await send(client, sessionId, {
        sessionUpdate: "terminal_update",
        terminalId: "term-cancel",
        capabilities: null,
        exitStatus: { signal },
      } as unknown as SessionUpdate);
      await send(client, sessionId, {
        sessionUpdate: "tool_call_update",
        toolCallId: "tool-terminal-cancel",
        status: "cancelled",
      } as unknown as SessionUpdate);
      await stateUpdate(client, sessionId, "idle", "end_turn");
      endWork(sessionId, entry);
      return;
    }
    if (scenario === "tool-cancel") {
      await stateUpdate(client, sessionId, "running");
      await send(client, sessionId, {
        sessionUpdate: "tool_call_update",
        toolCallId: "tool-held",
        title: "Hold a tool call",
        kind: "execute",
        status: "in_progress",
        capabilities: { cancel: {} },
      } as unknown as SessionUpdate);
      await new Promise<void>((resolve) => {
        toolWaiters.set("tool-held", resolve);
      });
      await send(client, sessionId, {
        sessionUpdate: "tool_call_update",
        toolCallId: "tool-held",
        capabilities: null,
        status: "cancelled",
      } as unknown as SessionUpdate);
      await stateUpdate(client, sessionId, "idle", "end_turn");
      endWork(sessionId, entry);
      return;
    }
    if (scenario === "cancel-inserted") {
      await stateUpdate(client, sessionId, "running");
      await agentChunk(client, sessionId, `agent-${messageSeq}`, "Working until stopped...");
      await entry.waitCancel;
      await agentChunk(client, sessionId, `agent-${messageSeq}`, " stopped.");
      await stateUpdate(client, sessionId, "idle", "cancelled");
      endWork(sessionId, entry);
      return;
    }
    if (scenario === "slow") {
      await stateUpdate(client, sessionId, "running");
      await agentChunk(client, sessionId, `agent-${messageSeq}`, "working on the first turn");
      if (process.env.ACP_V2_AGENT_CHILD === "1") {
        await new Promise<void>((resolveNow) => setTimeout(resolveNow, 1500));
      } else {
        await new Promise<void>((resolveNow) => slowGates.push(resolveNow));
      }
      await agentChunk(client, sessionId, `agent-${messageSeq}`, " first turn done");
      await stateUpdate(client, sessionId, "idle", "end_turn");
      endWork(sessionId, entry);
      return;
    }
    // Default: running → one streamed answer → idle.
    await stateUpdate(client, sessionId, "running");
    await agentChunk(client, sessionId, `agent-${messageSeq}`, `Answer to: ${userText}`);
    await stateUpdate(client, sessionId, "idle", "end_turn");
    endWork(sessionId, entry);
    if (scenario === "agent-work") {
      // Agent-initiated foreground work with no prompt (plan D7): running
      // without a submission, stoppable with session/cancel.
      setImmediate(() => {
        const followUp = beginWork(sessionId);
        void (async () => {
          await stateUpdate(client, sessionId, "running");
          await agentChunk(client, sessionId, `agent-${messageSeq}-goal`, "Pursuing a background goal...");
          await followUp.waitCancel;
          await agentChunk(client, sessionId, `agent-${messageSeq}-goal`, " goal stopped.");
          await stateUpdate(client, sessionId, "idle", "cancelled");
          endWork(sessionId, followUp);
        })().catch(() => { endWork(sessionId, followUp); });
      });
    }
  };

  const app = agent({ name: "v2-agent" })
    .onRequest(methods.agent.initialize, () => {
      received.initialize.push({});
      return {
        protocolVersion: 2,
        info: { name: "v2-agent", title: "ACP v2 fake agent", version: "1" },
        capabilities: {
          session: {
            prompt: {
              image: {},
              audio: {},
              embeddedContext: {},
              _meta: { "dev.schaltpult/heldPromptCancel": {} },
            },
            delete: {},
            ...(options.fork === true ? { fork: {} } : {}),
            additionalDirectories: {},
            ...(options.sessionOptionsCapability === true ? { options: {} } : {}),
          },
          ...(options.auth === true || options.authFile !== undefined ? { auth: options.authStatus === true ? { status: {} } : {} } : {}),
        },
        authMethods: options.auth === true
          ? [{ methodId: "agent-login", type: "agent", name: "Agent login" }]
          : [],
      };
    })
    .onRequest(methods.agent.auth.login, () => {
      received.login.push({});
      authenticated = true;
      return {};
    })
    .onRequest(methods.agent.auth.logout, () => {
      if (options.authStatus === true) authenticated = false;
      return {};
    })
    .onRequest(methods.agent.auth.status, () => (options.authFile !== undefined ? existsSync(options.authFile) : authenticated)
      ? { state: "authenticated", accounts: [{ label: "Demo Plan", active: true, email: "me@example.com" }] }
      : { state: "unauthenticated" })
    .onRequest(methods.agent.session.new, async ({ params }) => {
      sessionSeq += 1;
      const sessionId = `v2-session-${sessionSeq}`;
      const request = params as { configOptions?: Array<{ configId: string; type: string; value: unknown }> };
      received.newSession.push({ sessionId, request });
      sessions.push(sessionId);
      const applied = configOptions.map((option) => {
        const pick = request.configOptions?.find((entry) => entry.configId === option.configId);
        const loose = option as unknown as { type: string; options?: unknown };
        if (loose.type === "boolean" && pick?.type === "boolean" && typeof pick.value === "boolean") return { ...option, currentValue: pick.value } as SessionConfigOption;
        if (pick === undefined || loose.type !== "select" || typeof pick.value !== "string") return option;
        const rawOptions = Array.isArray(loose.options) ? loose.options : [];
        const values = rawOptions.flatMap((entry) => {
          const record = entry as { value?: unknown; options?: unknown };
          if (Array.isArray(record.options)) {
            return record.options.map((nested) => (nested as { value?: unknown }).value);
          }
          return [record.value];
        });
        if (!values.includes(pick.value)) return option;
        return { ...option, currentValue: pick.value };
      });
      return { sessionId, configOptions: applied as SessionConfigOption[], availableCommands };
    })
    .onRequest(methods.agent.session.options, async ({ params }) => {
      received.sessionOptions.push(params);
      return options.sessionOptions?.(params) ?? { configOptions, availableCommands };
    })
    .onRequest(methods.agent.session.list, async ({ params }) => {
      received.list.push(params);
      const cwd = typeof (params as { cwd?: unknown }).cwd === "string"
        ? (params as { cwd: string }).cwd
        : process.cwd();
      return {
        sessions: [
          // This process's own sessions (the peer-smoke script creates then
          // lists on one connection).
          ...[...sessions].reverse().map((sessionId, index) => ({
            sessionId,
            cwd,
            title: "V2 Session",
            updatedAt: new Date(Date.UTC(2026, 0, 3, 0, 0, index)).toISOString(),
          })),
          {
            sessionId: "v2-history",
            cwd,
            title: options.historyTitle ?? "V2 Earlier",
            updatedAt: new Date(Date.UTC(2026, 0, 2, 0, 0, 0)).toISOString(),
          },
        ],
      };
    })
    .onRequest(methods.agent.session.fork, async ({ params }) => {
      if (options.fork !== true) throw RequestError.methodNotFound("session/fork");
      forkSeq += 1;
      return { sessionId: `${params.sessionId}-fork-${forkSeq}` };
    })
    .onRequest(methods.agent.session.rewind, async ({ params, client }) => {
      if (options.fork !== true) throw RequestError.methodNotFound("session/rewind");
      await send(client, params.sessionId, { sessionUpdate: "session_rewound", cursorId: params.cursorId } as unknown as SessionUpdate);
      return {};
    })
    .onRequest(methods.agent.session.resume, async ({ params, client }) => {
      received.resume.push(params);
      const request = params as { sessionId: string; cwd: string; replayFrom?: { type?: string } };
      if (!authenticated) throw new RequestError(-32000, "Authentication required");
      if (request.sessionId === "v2-gone") throw new RequestError(-32002, "session not found", { sessionId: request.sessionId });
      const failing = request.sessionId === "v2-fail";
      if (request.replayFrom?.type === "start") {
        const retained = retainedUserMessage.get(request.sessionId) ?? "Earlier question";
        // Chunk replay starts with the empty-content primer (session setup).
        await send(client, request.sessionId, {
          sessionUpdate: "user_message",
          messageId: "history-user-1",
          content: [],
        } as unknown as SessionUpdate);
        await send(client, request.sessionId, {
          sessionUpdate: "user_message_chunk",
          messageId: "history-user-1",
          content: { type: "text", text: retained },
        } as unknown as SessionUpdate);
        if (options.fork === true) await forkCursor(client, request.sessionId, "user_message", "history-user-1", "before");
        await agentChunk(client, request.sessionId, "history-agent-1", "Replayed answer");
        if (options.fork === true) await forkCursor(client, request.sessionId, "agent_message", "history-agent-1", "after");
        // Per-session replay: the child's announcement + history are replayed
        // under its own replay_complete; the parent's boundary says nothing
        // about it (SDK header).
        const child = children.get(request.sessionId);
        if (child !== undefined) {
          await announceChild(client, request.sessionId, child, {
            capabilities: { cancel: {} },
            state: { state: "running" },
          });
          await childChunk(client, child.childSessionId, "child-history-1", "Replayed child answer");
          await send(client, child.childSessionId, { sessionUpdate: "replay_complete" } as unknown as SessionUpdate);
        }
        if (resumeGate !== undefined) await resumeGate;
        if (child !== undefined) {
          // Current state/capabilities follow the child's replay boundary.
          await announceChild(client, request.sessionId, child, {
            capabilities: { cancel: {} },
            state: { state: "running" },
          });
          await childState(client, child.childSessionId, "running");
        }
        await send(client, request.sessionId, { sessionUpdate: "replay_complete" } as unknown as SessionUpdate);
      }
      // Current-state synchronization: after replay (when asked), before the
      // response — also for a resume without replayFrom.
      await stateUpdate(client, request.sessionId, "idle", "end_turn");
      if (failing) throw new RequestError(-32603, "resume failed after replay");
      return { configOptions, availableCommands };
    })
    .onRequest(methods.agent.session.setConfigOption, async ({ params }) => {
      const index = configOptions.findIndex(option => option.configId === params.configId);
      const option = configOptions[index];
      if (option === undefined || typeof params.value !== typeof option.currentValue) throw new RequestError(-32602, "Unknown option or value");
      configOptions[index] = { ...option, currentValue: params.value } as SessionConfigOption;
      return { configOptions };
    })
    .onRequest(methods.agent.session.prompt, async ({ params, client, signal }) => {
      const request = params as { sessionId: string; prompt: ContentBlock[]; idempotencyKey?: unknown };
      const text = textOf(request.prompt);
      const idempotencyKey = typeof request.idempotencyKey === "string" ? request.idempotencyKey : undefined;
      received.prompt.push({
        sessionId: request.sessionId,
        text,
        prompt: request.prompt,
        ...(idempotencyKey !== undefined ? { idempotencyKey } : {}),
      });
      if (!authenticated) throw new RequestError(-32000, "Authentication required");
      // D6c: a repeated key is the same submission — answer with the original
      // messageId and insert nothing.
      if (idempotencyKey !== undefined) {
        const inserted = keyedMessageId.get(idempotencyKey);
        if (inserted !== undefined) return { messageId: inserted };
        const pending = keyedPending.get(idempotencyKey);
        if (pending !== undefined) return { messageId: await pending };
      }
      const scenario = scenarioOf(text);
      if (scenario === "reject") {
        // Pre-insertion rejection: no user_message update, no running state.
        throw new RequestError(-32602, "prompt rejected before insertion");
      }
      messageSeq += 1;
      const messageId = `user-${messageSeq}`;
      // The agent owns the message content; the renamed scenarios prove the
      // client reconciles by messageId, never by the submitted text.
      const canonicalText = scenario === "echo-rename-before" || scenario === "echo-rename-after"
        ? `renamed: ${text}`
        : text;
      // D6: foreground work is active — hold it; the idle boundary inserts
      // held prompts in arrival order.
      if (work.has(request.sessionId)) {
        let resolveInsertion!: (id: string) => void;
        let rejectInsertion!: (error: unknown) => void;
        const insertion = new Promise<string>((resolveNow, rejectNow) => {
          resolveInsertion = resolveNow;
          rejectInsertion = rejectNow;
        });
        if (idempotencyKey !== undefined) keyedPending.set(idempotencyKey, insertion);
        const queue = held.get(request.sessionId) ?? [];
        const heldEntry: HeldPrompt = {
          text: canonicalText,
          messageId,
          scenario,
          client,
          resolve(id) {
            if (idempotencyKey !== undefined) {
              keyedPending.delete(idempotencyKey);
              persistKey(idempotencyKey, id);
            }
            resolveInsertion(id);
          },
          reject(error) {
            if (idempotencyKey !== undefined) keyedPending.delete(idempotencyKey);
            rejectInsertion(error);
          },
        };
        queue.push(heldEntry);
        held.set(request.sessionId, queue);
        // $/cancel_request aborts this handler's signal: a held prompt still
        // queued leaves it and answers -32800 like a Stop.
        const onCancel = (): void => {
          const current = held.get(request.sessionId);
          const index = current?.indexOf(heldEntry) ?? -1;
          if (current === undefined || index < 0) return;
          current.splice(index, 1);
          if (current.length === 0) held.delete(request.sessionId);
          heldEntry.reject(new RequestError(-32800, "prompt cancelled before insertion"));
        };
        signal.addEventListener("abort", onCancel, { once: true });
        try {
          return { messageId: await insertion };
        } finally {
          signal.removeEventListener("abort", onCancel);
        }
      }
      retainedUserMessage.set(request.sessionId, text);
      logInsertion(messageId, canonicalText);
      if (idempotencyKey !== undefined) persistKey(idempotencyKey, messageId);
      const entry = beginWork(request.sessionId);
      if (scenario === "echo-before" || scenario === "echo-rename-before") {
        await userMessage(client, request.sessionId, messageId, canonicalText);
      }
      // The response acknowledges insertion only; all foreground work follows.
      const startAfterResponse = (): void => {
        if (scenario === "echo-chunks") {
          void (async () => {
            await send(client, request.sessionId, {
              sessionUpdate: "user_message",
              messageId,
              content: [],
            } as unknown as SessionUpdate);
            await send(client, request.sessionId, {
              sessionUpdate: "user_message_chunk",
              messageId,
              content: { type: "text", text: "hello " },
            } as unknown as SessionUpdate);
            await send(client, request.sessionId, {
              sessionUpdate: "user_message_chunk",
              messageId,
              content: { type: "text", text: "echo" },
            } as unknown as SessionUpdate);
          })().catch(() => {});
        }
        // Every inserted prompt is reported live; echo-before already did it
        // and echo-chunks uses streamed chunks instead.
        if (scenario !== "echo-before" && scenario !== "echo-rename-before" && scenario !== "echo-chunks") {
          void userMessage(client, request.sessionId, messageId, canonicalText).catch(() => {});
        }
        void runWork(client, request.sessionId, scenario, entry, text).catch(() => { endWork(request.sessionId, entry); });
      };
      if (scenario === "cancel-held") {
        // Held: the response stays pending until insertion; cancellation
        // answers -32800 after the final updates and idle(cancelled).
        await stateUpdate(client, request.sessionId, "running");
        await agentChunk(client, request.sessionId, `agent-${messageSeq}`, "Working until stopped...");
        await entry.waitCancel;
        await agentChunk(client, request.sessionId, `agent-${messageSeq}`, " stopped.");
        await stateUpdate(client, request.sessionId, "idle", "cancelled");
        endWork(request.sessionId, entry);
        throw new RequestError(-32800, "prompt cancelled before insertion");
      }
      if (scenario === "drop-response") {
        // Inserted, then the response is lost with the transport/process.
        await userMessage(client, request.sessionId, messageId, canonicalText);
        await settle();
        setImmediate(() => {
          if (options.onDropResponse !== undefined) options.onDropResponse();
          else process.exit(0);
        });
        return await new Promise<never>(() => {});
      }
      if (scenario === "bad-response") {
        // Inserted, but the answer is unusable — the client cannot know the
        // messageId, so its insertion is uncertain (same as a lost response).
        await userMessage(client, request.sessionId, messageId, canonicalText);
        endWork(request.sessionId, entry);
        return null as unknown as { messageId: string };
      }
      setImmediate(startAfterResponse);
      return { messageId };
    })
    .onRequest(methods.agent.session.close, ({ params }) => {
      rejectHeld((params as { sessionId?: string }).sessionId);
      return {};
    })
    .onRequest(methods.agent.terminal.cancel, ({ params }) => {
      const request = params as { sessionId?: string; terminalId?: string };
      received.terminalCancel.push(request);
      const waiter = request.terminalId === undefined ? undefined : terminalWaiters.get(request.terminalId);
      if (waiter === undefined) throw new RequestError(-32602, "terminal is not cancellable");
      terminalWaiters.delete(request.terminalId!);
      waiter("SIGTERM");
      return {};
    })
    .onRequest(methods.agent.toolCall.cancel, ({ params }) => {
      const request = params as { sessionId?: string; toolCallId?: string };
      received.toolCancel.push(request);
      const waiter = request.toolCallId === undefined ? undefined : toolWaiters.get(request.toolCallId);
      if (waiter === undefined) throw new RequestError(-32602, "tool call is not cancellable");
      toolWaiters.delete(request.toolCallId!);
      waiter();
      return {};
    })
    .onNotification(methods.agent.session.cancel, ({ params }) => {
      const sessionId = (params as { sessionId: string }).sessionId;
      received.cancel.push({ sessionId });
      rejectHeld(sessionId);
      work.get(sessionId)?.cancel();
    });

  return {
    app,
    received,
    updates,
    sessions,
    releaseTerminal(terminalId, signal = "SIGTERM") {
      const waiter = terminalWaiters.get(terminalId);
      if (waiter === undefined) return false;
      terminalWaiters.delete(terminalId);
      waiter(signal);
      return true;
    },
    releaseTool(toolCallId) {
      const waiter = toolWaiters.get(toolCallId);
      if (waiter === undefined) return false;
      toolWaiters.delete(toolCallId);
      waiter();
      return true;
    },
    holdResume() {
      if (resumeGate === undefined) {
        resumeGate = new Promise<void>((resolve) => { releaseResumeGate = resolve; });
      }
      return () => {
        const release = releaseResumeGate;
        releaseResumeGate = undefined;
        resumeGate = undefined;
        release?.();
      };
    },
    releaseSlow() {
      const release = slowGates.shift();
      release?.();
      return release !== undefined;
    },
    childOf: (rootSessionId) => children.get(rootSessionId),
    connect(stream) {
      connection = app.connect(stream);
      return connection;
    },
  };
}

/** Child mode: NDJSON over stdio, indistinguishable from a real agent. */
export function startChild(): AgentConnection {
  const harness = createV2Agent({ auth: process.env.V2_AGENT_AUTH === "1", authStatus: process.env.V2_AGENT_AUTH_STATUS === "1", authFile: process.env.V2_AGENT_AUTH_FILE, fork: process.env.V2_AGENT_FORK === "1" });
  const stream = ndJsonStream(
    Writable.toWeb(process.stdout) as unknown as WritableStream<Uint8Array>,
    Readable.toWeb(process.stdin) as unknown as ReadableStream<Uint8Array>,
  );
  return harness.connect(stream);
}

if (process.env.ACP_V2_AGENT_CHILD === "1") {
  startChild();
}
