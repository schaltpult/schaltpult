// Structural surface the v2 fake agent exposes to its scenario modules. No SDK
// types here: the single SDK cast lives in v2Agent's draftUpdate boundary.

export type V2ChildRecord = { childSessionId: string; title: string; description: string };

/** Opaque SDK context: scenario modules only pass it through to ctx helpers. */
export type V2ScenarioClient = object;

export type V2Work = {
  cancelled: boolean;
  /** Resolves when session/cancel arrives. */
  waitCancel: Promise<void>;
  cancel(): void;
};

export type V2WorkRequest = {
  client: V2ScenarioClient;
  sessionId: string;
  scenario: string;
  entry: V2Work;
  userText: string;
};

export type V2ScenarioHandler = (
  ctx: V2ScenarioContext,
  request: V2WorkRequest,
) => Promise<void>;

export type V2ScenarioContext = {
  /** One untyped draft update crossing the v2 SDK boundary (named once). */
  send(
    client: V2ScenarioClient,
    sessionId: string,
    fields: Record<string, unknown>,
  ): Promise<void>;
  stateUpdate(
    client: V2ScenarioClient,
    sessionId: string,
    state: "running" | "idle" | "requires_action",
    stopReason?: string,
    error?: unknown,
    background?: readonly unknown[],
  ): Promise<void>;
  userMessage(
    client: V2ScenarioClient,
    sessionId: string,
    messageId: string,
    text: string,
  ): Promise<void>;
  agentChunk(
    client: V2ScenarioClient,
    sessionId: string,
    messageId: string,
    text: string,
  ): Promise<void>;
  agentMessage(
    client: V2ScenarioClient,
    sessionId: string,
    messageId: string,
    text: string,
  ): Promise<void>;
  toolContentChunk(
    client: V2ScenarioClient,
    sessionId: string,
    toolCallId: string,
    text: string,
  ): Promise<void>;
  planUpdate(client: V2ScenarioClient, sessionId: string, plan: unknown): Promise<void>;
  childState(
    client: V2ScenarioClient,
    childSessionId: string,
    state: "running" | "idle" | "requires_action",
    stopReason?: string,
    error?: unknown,
  ): Promise<void>;
  childChunk(
    client: V2ScenarioClient,
    childSessionId: string,
    messageId: string,
    text: string,
  ): Promise<void>;
  announceChild(
    client: V2ScenarioClient,
    rootSessionId: string,
    child: V2ChildRecord,
    extra?: Record<string, unknown>,
  ): Promise<void>;
  childFor(rootSessionId: string): V2ChildRecord;
  beginWork(sessionId: string): V2Work;
  endWork(sessionId: string, entry: V2Work): void;
  requestPermission(
    client: V2ScenarioClient,
    sessionId: string,
    params: Record<string, unknown>,
  ): Promise<unknown>;
  /** Current prompt counter (another prompt can advance it while awaiting). */
  currentMessageSeq(): number;
  /** Wait for the slow gate (or the child-mode delay). */
  waitSlow(): Promise<void>;
  /** Resolves with the signal of a terminal/cancel for `terminalId`. */
  waitForTerminalCancel(terminalId: string): Promise<string>;
  /** Resolves when a toolCall/cancel arrives for `toolCallId`. */
  waitForToolCancel(toolCallId: string): Promise<void>;
  requestError(code: number, message: string): Error;
};
