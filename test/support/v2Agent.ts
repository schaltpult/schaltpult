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
//   "permission-left"    a permission the agent forgets: blocked, then idle
//   "background-question" a permission asked while idle; it stays open
//   "subagents-left"     the same for a child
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
import { join } from "node:path";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { installTransportLifetime } from "./fixtureLifetime.ts";
import { deferred, type Deferred } from "./deferred.ts";
import { settle } from "./ticks.ts";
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
  type QuotaStatusResponse,
  type RequestPermissionSubject,
  type SessionConfigOption,
  type SessionOptionsRequest,
  type SessionOptionsResponse,
  type SessionUpdate,
  type ToolCallUpdate,
  type Stream,
} from "@agentclientprotocol/sdk/experimental/v2/unstable";
import type {
  V2ChildRecord,
  V2ScenarioClient,
  V2ScenarioContext,
  V2ScenarioHandler,
  V2Work,
  V2WorkRequest,
} from "./v2Scenarios/context.ts";
import { permissionScenarioHandlers, ruleRequestHandler } from "./v2Scenarios/permissions.ts";
import { toolScenarioHandlers } from "./v2Scenarios/tools.ts";
import { planScenarioHandlers } from "./v2Scenarios/plans.ts";
import { diffScenarioHandlers } from "./v2Scenarios/diffs.ts";
import { subagentScenarioHandlers } from "./v2Scenarios/subagents.ts";
import { usageScenarioHandlers } from "./v2Scenarios/usage.ts";
import { cancelScenarioHandlers, runCancelHeldPrompt, runDefaultWork } from "./v2Scenarios/cancel.ts";
import { displayScenarioHandlers } from "./v2Scenarios/display.ts";
import { canonicalPromptText, emitAfterResponse, emitBeforeResponse } from "./v2Scenarios/echo.ts";

export type { V2ChildRecord } from "./v2Scenarios/context.ts";

/** Script path the real-child tests launch with `--no-warnings`. */
export const V2_AGENT_SCRIPT = join(process.cwd(), "test/support/v2Agent.ts");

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
  /** Advertise `quota` and answer `quota/status` with this snapshot. */
  quota?: QuotaStatusResponse;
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

/** Ordered keyword table: first match wins, so branch order is data. */
export const SCENARIO_MATCHERS: readonly { match: string | RegExp; scenario: string }[] = [
  // First, and as written: it carries paths.
  { match: /rule-request /, scenario: "rule-request" },
  { match: "drop-response", scenario: "drop-response" },
  { match: "bad-response", scenario: "bad-response" },
  { match: "slow", scenario: "slow" },
  { match: "subagents-error", scenario: "subagents-error" },
  { match: "notice-update", scenario: "notice-update" },
  { match: "usage-limit-unknown", scenario: "usage-limit-unknown" },
  { match: "usage-limit", scenario: "usage-limit" },
  { match: "error-generic", scenario: "error-generic" },
  { match: "subagents-parent-cancel", scenario: "subagents-parent-cancel" },
  { match: "subagents-left", scenario: "subagents-left" },
  { match: "background-question", scenario: "background-question" },
  { match: "permission-left", scenario: "permission-left" },
  { match: "subagents-hold", scenario: "subagents-hold" },
  { match: "subagents", scenario: "subagents" },
  { match: "permission-command", scenario: "permission-command" },
  { match: "permission-none", scenario: "permission-none" },
  { match: "permission", scenario: "permission" },
  { match: "terminal-cancel", scenario: "terminal-cancel" },
  { match: "terminal", scenario: "terminal" },
  { match: "tool-cancel", scenario: "tool-cancel" },
  { match: /cancel-held|please hold/, scenario: "cancel-held" },
  { match: /cancel|please stop/, scenario: "cancel-inserted" },
  { match: "agent-work", scenario: "agent-work" },
  { match: "toolchunks", scenario: "toolchunks" },
  { match: "plans", scenario: "plans" },
  { match: /two files/, scenario: "diffs-two-files" },
  { match: "diffs", scenario: "diffs" },
  { match: "replace", scenario: "replace" },
  { match: "background-list", scenario: "background-list" },
  { match: "background", scenario: "background" },
  { match: "tools", scenario: "tools" },
  { match: "error-after", scenario: "error-after" },
  { match: "reject", scenario: "reject" },
  { match: "echo-rename-before", scenario: "echo-rename-before" },
  { match: "echo-rename-after", scenario: "echo-rename-after" },
  { match: "echo-before", scenario: "echo-before" },
  { match: "echo-chunks", scenario: "echo-chunks" },
];

export function scenarioOf(text: string): string {
  const value = text.toLowerCase();
  for (const entry of SCENARIO_MATCHERS) {
    const hit = typeof entry.match === "string"
      ? value.includes(entry.match)
      : entry.match.test(value);
    if (!hit) continue;
    if (entry.scenario === "rule-request") return text.slice(text.indexOf("rule-request "));
    return entry.scenario;
  }
  return "echo-after";
}

/** The one named place an untyped draft update crosses the v2 SDK boundary. */
export function draftUpdate(fields: Record<string, unknown>): SessionUpdate {
  return fields as unknown as SessionUpdate;
}

const SCENARIO_HANDLERS: Record<string, V2ScenarioHandler> = {
  ...permissionScenarioHandlers,
  ...toolScenarioHandlers,
  ...planScenarioHandlers,
  ...diffScenarioHandlers,
  ...subagentScenarioHandlers,
  ...usageScenarioHandlers,
  ...cancelScenarioHandlers,
  ...displayScenarioHandlers,
};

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
    });
  const children = new Map<string, V2ChildRecord>();
  const work = new Map<string, V2Work>();
  /** V9 (D6): prompts the agent holds while foreground work is active. */
  const held = new Map<string, HeldPrompt[]>();
  /** V9 (D6c): insertion by idempotency key, across connections/restarts. */
  const keyedMessageId = new Map<string, string>();
  const keyedPending = new Map<string, Promise<string>>();
  const slowGates: Deferred<void>[] = [];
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
  let resumeGate: Deferred<void> | undefined;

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

  const send = async (client: AgentContext, sessionId: string, fields: Record<string, unknown>): Promise<void> => {
    const update = draftUpdate(fields);
    updates.push({ sessionId, update });
    await client.notify(methods.client.session.update, { sessionId, update });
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
    });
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
    });
  const agentChunk = (client: AgentContext, sessionId: string, messageId: string, text: string): Promise<void> =>
    send(client, sessionId, {
      sessionUpdate: "agent_message_chunk",
      messageId,
      content: { type: "text", text },
    });
  const agentMessage = (client: AgentContext, sessionId: string, messageId: string, text: string): Promise<void> =>
    send(client, sessionId, {
      sessionUpdate: "agent_message",
      messageId,
      content: [{ type: "text", text }],
    });
  const toolContentChunk = (client: AgentContext, sessionId: string, toolCallId: string, text: string): Promise<void> =>
    send(client, sessionId, {
      sessionUpdate: "tool_call_content_chunk",
      toolCallId,
      content: { type: "content", content: { type: "text", text } },
    });
  const planUpdate = (client: AgentContext, sessionId: string, plan: unknown): Promise<void> =>
    send(client, sessionId, { sessionUpdate: "plan_update", plan });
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
    });
  const childChunk = (client: AgentContext, childSessionId: string, messageId: string, text: string): Promise<void> =>
    send(client, childSessionId, {
      sessionUpdate: "agent_message_chunk",
      messageId,
      content: { type: "text", text },
    });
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
    });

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

  const beginWork = (sessionId: string): V2Work => {
    const waitCancel = deferred<void>();
    const entry: V2Work = {
      cancelled: false,
      waitCancel: waitCancel.promise,
      cancel: () => { entry.cancelled = true; waitCancel.resolve(); },
    };
    work.set(sessionId, entry);
    return entry;
  };
  const endWork = (sessionId: string, entry: V2Work): void => {
    if (work.get(sessionId) === entry) work.delete(sessionId);
  };

  const asContext = (client: V2ScenarioClient): AgentContext => client as AgentContext;
  const scenarioContext: V2ScenarioContext = {
    send: (client, sessionId, fields) => send(asContext(client), sessionId, fields),
    stateUpdate: (client, sessionId, state, stopReason, error, background) =>
      stateUpdate(asContext(client), sessionId, state, stopReason, error, background),
    userMessage: (client, sessionId, messageId, text) => userMessage(asContext(client), sessionId, messageId, text),
    agentChunk: (client, sessionId, messageId, text) => agentChunk(asContext(client), sessionId, messageId, text),
    agentMessage: (client, sessionId, messageId, text) => agentMessage(asContext(client), sessionId, messageId, text),
    toolContentChunk: (client, sessionId, toolCallId, text) =>
      toolContentChunk(asContext(client), sessionId, toolCallId, text),
    planUpdate: (client, sessionId, plan) => planUpdate(asContext(client), sessionId, plan),
    childState: (client, childSessionId, state, stopReason, error) =>
      childState(asContext(client), childSessionId, state, stopReason, error),
    childChunk: (client, childSessionId, messageId, text) =>
      childChunk(asContext(client), childSessionId, messageId, text),
    announceChild: (client, rootSessionId, child, extra) =>
      announceChild(asContext(client), rootSessionId, child, extra),
    childFor,
    beginWork,
    endWork,
    requestPermission: (client, sessionId, params) =>
      asContext(client).request(methods.client.session.requestPermission, { ...params, sessionId } as never),
    currentMessageSeq: () => messageSeq,
    waitSlow: () => {
      if (process.env.ACP_V2_AGENT_CHILD === "1") return new Promise<void>((resolveNow) => setTimeout(resolveNow, 1500));
      const gate = deferred<void>();
      slowGates.push(gate);
      return gate.promise;
    },
    waitForTerminalCancel: (terminalId) => new Promise<string>((resolveNow) => { terminalWaiters.set(terminalId, resolveNow); }),
    waitForToolCancel: (toolCallId) => new Promise<void>((resolveNow) => { toolWaiters.set(toolCallId, resolveNow); }),
    requestError: (code, message) => new RequestError(code, message),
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

  const runWork = async (client: AgentContext, sessionId: string, scenario: string, entry: V2Work, userText: string): Promise<void> => {
    if (scenario === "reject") {
      throw new RequestError(-32602, "prompt rejected before insertion");
    }
    const request: V2WorkRequest = { client, sessionId, scenario, entry, userText };
    if (scenario.startsWith("rule-request ")) {
      await ruleRequestHandler(scenarioContext, request);
      return;
    }
    const handler = SCENARIO_HANDLERS[scenario];
    if (handler !== undefined) {
      await handler(scenarioContext, request);
      return;
    }
    await runDefaultWork(scenarioContext, request);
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
          ...(options.quota === undefined ? {} : { quota: {} }),
        },
        authMethods: options.auth === true
          ? [{ methodId: "agent-login", type: "agent", name: "Agent login" }]
          : [],
      };
    })
    .onRequest(methods.agent.quota.status, () => options.quota ?? { pools: [] })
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
      await send(client, params.sessionId, { sessionUpdate: "session_rewound", cursorId: params.cursorId });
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
        });
        await send(client, request.sessionId, {
          sessionUpdate: "user_message_chunk",
          messageId: "history-user-1",
          content: { type: "text", text: retained },
        });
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
          await send(client, child.childSessionId, { sessionUpdate: "replay_complete" });
        }
        if (resumeGate !== undefined) await resumeGate.promise;
        if (child !== undefined) {
          // Current state/capabilities follow the child's replay boundary.
          await announceChild(client, request.sessionId, child, {
            capabilities: { cancel: {} },
            state: { state: "running" },
          });
          await childState(client, child.childSessionId, "running");
        }
        await send(client, request.sessionId, { sessionUpdate: "replay_complete" });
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
      const canonicalText = canonicalPromptText(scenario, text);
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
      await emitBeforeResponse(scenarioContext, {
        client, sessionId: request.sessionId, scenario, entry, userText: text, messageId, canonicalText,
      });
      // The response acknowledges insertion only; all foreground work follows.
      const startAfterResponse = (): void => {
        emitAfterResponse(scenarioContext, {
          client, sessionId: request.sessionId, scenario, entry, userText: text, messageId, canonicalText,
        });
        void runWork(client, request.sessionId, scenario, entry, text).catch(() => { endWork(request.sessionId, entry); });
      };
      if (scenario === "cancel-held") {
        // Held: the response stays pending until insertion; cancellation
        // answers -32800 after the final updates and idle(cancelled).
        await runCancelHeldPrompt(scenarioContext, {
          client, sessionId: request.sessionId, scenario, entry, userText: text,
        });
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
      resumeGate ??= deferred<void>();
      return () => {
        const gate = resumeGate;
        resumeGate = undefined;
        gate?.resolve();
      };
    },
    releaseSlow() {
      const gate = slowGates.shift();
      gate?.resolve();
      return gate !== undefined;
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
  installTransportLifetime();
  let quota: QuotaStatusResponse | undefined;
  if (process.env.V2_AGENT_QUOTA !== undefined) {
    try { quota = JSON.parse(process.env.V2_AGENT_QUOTA) as QuotaStatusResponse; } catch { /* malformed: no quota */ }
  }
  const harness = createV2Agent({ auth: process.env.V2_AGENT_AUTH === "1", authStatus: process.env.V2_AGENT_AUTH_STATUS === "1", authFile: process.env.V2_AGENT_AUTH_FILE, fork: process.env.V2_AGENT_FORK === "1", ...(quota === undefined ? {} : { quota }) });
  const stream = ndJsonStream(
    Writable.toWeb(process.stdout) as unknown as WritableStream<Uint8Array>,
    Readable.toWeb(process.stdin) as unknown as ReadableStream<Uint8Array>,
  );
  return harness.connect(stream);
}

if (process.env.ACP_V2_AGENT_CHILD === "1") {
  startChild();
}
