// 56-02: the real-server harness for child-subagent evidence tests. It is the
// upload harness (cookie bootstrap + WebSocket client + launch/marker helpers)
// pointed at the nested-child fixture agent, with child-oriented helper names.
// Every failure path disposes the server before rethrowing (AGENTS.md: never
// leak a child).
import assert from "node:assert/strict";
import {
  startUploadServer,
  type UploadClient,
  type UploadFrame,
  type UploadProject,
  type UploadServer,
} from "./uploadServerHarness.js";
import { delay } from "./ticks.js";
import { waitForValue } from "./waitFor.js";
import { SUBAGENT_SMOKE_AGENT } from "./smokeAgents.js";

export { SUBAGENT_SMOKE_AGENT };

export type ChildClient = UploadClient;
export type ChildFrame = UploadFrame;
export type ChildProject = UploadProject;

export type ChildServer = UploadServer & {
  /** The fixture agent's marker log (session-new / session-load /
   * session-resume / prompt-start lines). */
  childMarkerLines(): Promise<string[]>;
  /** Resolve once the marker log satisfies the predicate. */
  waitForChildMarker(predicate: (lines: string[]) => boolean, label: string, timeoutMs?: number): Promise<void>;
};

export async function startChildServer(opts: { root?: string; env?: Record<string, string> } = {}): Promise<ChildServer> {
  const server = await startUploadServer({
    agentName: "subagent",
    agentScript: SUBAGENT_SMOKE_AGENT,
    ...(opts.root !== undefined ? { root: opts.root } : {}),
    ...(opts.env !== undefined ? { env: opts.env } : {}),
  });
  return {
    ...server,
    // Spread evaluates the live getter while `project` is still unset; re-expose it.
    get project() { return server.project; },
    childMarkerLines: () => server.markerLines(),
    waitForChildMarker: (predicate, label, timeoutMs) => server.waitForMarker(predicate, label, timeoutMs),
  };
}

/** The marker lines that prove an ACP session navigation/prompt happened. */
export function navigationMarkerLines(lines: readonly string[]): string[] {
  return lines.filter(line =>
    line.startsWith("session-new")
    || line.startsWith("session-load")
    || line.startsWith("session-resume")
    || line.startsWith("prompt-start"),
  );
}

/** Wait for the root's own text op and the idle turn frame that follows it, so
 *  every frame a setup prompt produces lands before a test starts measuring. */
export async function waitForRootTurnSettled(client: ChildClient, text: string, from = 0): Promise<void> {
  const op = await client.waitFor(
    frame => frame.t === "op" && JSON.stringify(frame).includes(text),
    `root transcript ${text}`,
    from,
  );
  await client.waitFor(frame => frame.t === "turn" && frame.ready === true, "root ready", client.frames.indexOf(op));
}

/** The beforeEach shared by the real-server child suites: start the server,
 *  connect, launch a "subagent" chat and wait for `turn.ready`. The launch is
 *  posted before the connection settles; `turn.ready` is the host's own
 *  readiness signal (session/new happens at the first send). A failed setup
 *  closes the socket and disposes the server before rethrowing, so the caller
 *  never owns a half-started child. */
export async function startReadyChild(
  options: { env?: Record<string, string> } = {},
): Promise<{ server: ChildServer; client: ChildClient; chatId: string }> {
  const server = await startChildServer(options.env === undefined ? {} : { env: options.env });
  let client: ChildClient | undefined;
  try {
    client = await server.connect();
    const launched = await server.launch(client, "subagent");
    await client.waitFor(frame => frame.t === "turn" && frame.ready === true, "chat ready");
    return { server, client, chatId: launched.chatId };
  } catch (error) {
    client?.ws.close();
    await server.dispose();
    throw error;
  }
}

/** The id and title every overview child row carries; callers narrow `R` to their richer row type. */
export type OverviewRow = { childId: string; title: string };

/** The `childId` of the child row titled `title` in the newest overview snapshot (at or after
 *  frame `from`) that shows it under root `chatId`; polls every 25 ms until `timeoutMs`. */
export async function announcedChildId(
  client: ChildClient,
  chatId: string,
  title: string,
  from: number,
  timeoutMs: number,
): Promise<string> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    for (let index = client.frames.length - 1; index >= from; index -= 1) {
      const frame = client.frames[index]!;
      if (frame.t !== "overview") continue;
      const snapshot = frame.snapshot as { cards?: { chatId: string; children?: { childId: string; title: string }[] }[] };
      const row = snapshot?.cards?.find(card => card.chatId === chatId)?.children?.find(r => r.title === title);
      if (row !== undefined) return row.childId;
    }
    await delay(25);
  }
  throw new Error(`timed out waiting for the ${title} child row`);
}

/** The latest overview snapshot's rows for one root (empty before the first
 *  publish; the latest non-empty card is the answer). */
export function overviewRows<R extends OverviewRow = OverviewRow>(client: ChildClient, chatId: string, from = 0): R[] {
  for (let index = client.frames.length - 1; index >= from; index -= 1) {
    const frame = client.frames[index]!;
    if (frame.t !== "overview") continue;
    const snapshot = frame.snapshot as { cards?: { chatId: string; children?: R[] }[] } | undefined;
    const card = snapshot?.cards?.find(entry => entry.chatId === chatId);
    if (card !== undefined) return card.children ?? [];
  }
  return [];
}

/** Poll (every 25 ms, up to `timeoutMs`) until the row titled `title` satisfies `predicate`. */
export async function waitForOverviewRow<R extends OverviewRow = OverviewRow>(
  client: ChildClient,
  chatId: string,
  title: string,
  predicate: (row: R) => boolean,
  label: string,
  from = 0,
  timeoutMs = 30_000,
): Promise<R> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const found = overviewRows<R>(client, chatId, from).find(row => row.title === title);
    if (found !== undefined && predicate(found)) return found;
    await delay(25);
  }
  throw new Error(`timed out waiting for ${label} (rows: ${JSON.stringify(overviewRows<R>(client, chatId, from))})`);
}

/** The rows of the newest overview card for `chatId` that carries children (empty when none does). */
export function latestRows<R extends OverviewRow = OverviewRow>(client: ChildClient, chatId: string): R[] {
  for (let index = client.frames.length - 1; index >= 0; index -= 1) {
    const frame = client.frames[index]!;
    if (frame.t !== "overview") continue;
    const snapshot = frame.snapshot as { cards?: { chatId: string; children?: R[] }[] } | undefined;
    const card = snapshot?.cards?.find(entry => entry.chatId === chatId);
    if (card !== undefined && card.children !== undefined) return card.children;
  }
  return [];
}

/** Poll (every 25 ms, `attempts` times) for a `latestRows` row titled `title`; fails with `assert.fail`. */
export async function waitForLatestRow<R extends OverviewRow = OverviewRow>(
  client: ChildClient,
  chatId: string,
  title: string,
  attempts: number,
): Promise<R> {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const row = latestRows<R>(client, chatId).find(candidate => candidate.title === title);
    if (row !== undefined) return row;
    await delay(25);
  }
  assert.fail(`no overview row titled ${title}`);
}

/** Send one root prompt through `send` and wait for its marker. `settle` waits for the root
 *  turn to go ready again, so a following prompt is accepted rather than queued. */
export async function promptAndAwaitMarker(
  server: ChildServer,
  client: ChildClient,
  send: (command: string, extra?: Record<string, unknown>) => void,
  text: string,
  marker: string,
  settle: boolean,
  timeoutMs?: number,
): Promise<number> {
  const before = (await server.childMarkerLines()).filter(line => line.startsWith(marker)).length;
  const from = client.frames.length;
  send("chat/send", { text });
  await server.waitForChildMarker(
    lines => lines.filter(line => line.startsWith(marker)).length > before,
    `${marker} #${before + 1}`,
    timeoutMs,
  );
  if (settle) await client.waitFor(frame => frame.t === "turn" && frame.ready === true, "turn ready", from);
  return before;
}

/** The notice frames a connection received from `from` on. */
export function noticeFrames(client: ChildClient, from = 0): ChildFrame[] {
  return client.frames.filter((frame, index) => index >= from && frame.t === "notice");
}

/** The text of every notice frame received from `from` on. */
export function noticeTexts(client: ChildClient, from = 0): string[] {
  return noticeFrames(client, from).map(frame => String(frame.text ?? ""));
}

/** Frames in `[from, end)` that satisfy `predicate`. */
export function framesOf(
  frames: readonly ChildFrame[],
  predicate: (frame: ChildFrame) => boolean,
  from = 0,
): ChildFrame[] {
  return frames.filter((frame, index) => index >= from && predicate(frame));
}

/** The interaction card fields these suites read; a suite may narrow `C`. */
export type InteractionCard = {
  kind?: string;
  interactionId: string;
  childId?: string;
  requestId?: string | number;
  mode?: string;
  options?: string[];
  [key: string]: unknown;
};

export type InteractionsFrame<C = InteractionCard> = ChildFrame & {
  interactions?: C[];
  partialForms?: Record<string, Record<string, unknown>>;
  generation?: number;
};

/** The latest interactions push for `chatId` at or after `from`. */
export function latestInteractions<C = InteractionCard>(
  client: ChildClient,
  chatId: string,
  from = 0,
): InteractionsFrame<C> | undefined {
  return client.frames
    .filter((frame, index): frame is InteractionsFrame<C> =>
      index >= from && frame.t === "interactions" && frame.chatId === chatId)
    .at(-1);
}

/** Poll every 25 ms until the latest interactions frame's cards satisfy `predicate`. */
export function waitForCards<C = InteractionCard>(
  client: ChildClient,
  chatId: string,
  from: number,
  predicate: (cards: readonly C[]) => boolean,
  label: string,
  timeoutMs = 45_000,
): Promise<InteractionsFrame<C>> {
  return waitForValue(
    () => {
      const frame = latestInteractions<C>(client, chatId, from);
      return frame !== undefined && predicate(frame.interactions ?? []) ? frame : undefined;
    },
    () => `${label} (cards: ${JSON.stringify(latestInteractions<C>(client, chatId, from)?.interactions ?? [])})`,
    { timeoutMs, intervalMs: 25 },
  );
}

/** The overview card for `chatId` from the newest overview frame at or after `from`. */
export function latestOverviewCard<C = Record<string, unknown>>(
  client: ChildClient,
  chatId: string,
  from = 0,
): C | undefined {
  for (let index = client.frames.length - 1; index >= from; index -= 1) {
    const frame = client.frames[index]!;
    if (frame.t !== "overview") continue;
    const snapshot = frame.snapshot as { cards?: { chatId: string }[] } | undefined;
    const card = snapshot?.cards?.find(entry => entry.chatId === chatId);
    if (card !== undefined) return card as C;
  }
  return undefined;
}

/** Poll until the latest overview card for `chatId` satisfies `predicate`. */
export function waitForOverviewCard<C = Record<string, unknown>>(
  client: ChildClient,
  chatId: string,
  predicate: (card: C) => boolean,
  label: string,
  from = 0,
  timeoutMs = 30_000,
): Promise<C> {
  return waitForValue(
    () => {
      const card = latestOverviewCard<C>(client, chatId, from);
      return card !== undefined && predicate(card) ? card : undefined;
    },
    () => `${label} (card: ${JSON.stringify(latestOverviewCard<C>(client, chatId, from))})`,
    { timeoutMs, intervalMs: 25 },
  );
}

/** Select a child: the activation view and its snapshot frames. */
export async function selectChildIn(
  client: ChildClient,
  projectId: string,
  chatId: string,
  childId: string,
  timeoutMs = 20_000,
): Promise<{ from: number; view: ChildFrame; snapshot: ChildFrame }> {
  const from = client.frames.length;
  client.send({ command: "child/select", projectId, chatId, childId });
  const view = await client.waitFor(
    frame => frame.t === "view" && frame.view === "show-child" && frame.childId === childId,
    `show-child ${childId}`,
    from,
    timeoutMs,
  );
  const snapshot = await client.waitFor(
    frame => frame.t === "snapshot" && frame.childId === childId,
    `child snapshot ${childId}`,
    from,
    timeoutMs,
  );
  return { from, view, snapshot };
}

/** Return a connection to the root view: show-chat and its snapshot frames. */
export async function selectRootIn(
  client: ChildClient,
  projectId: string,
  chatId: string,
  timeoutMs = 20_000,
): Promise<{ from: number; view: ChildFrame; snapshot: ChildFrame }> {
  const from = client.frames.length;
  client.send({ command: "child/select", projectId, chatId });
  const view = await client.waitFor(
    frame => frame.t === "view" && frame.view === "show-chat",
    "root view",
    from,
    timeoutMs,
  );
  const snapshot = await client.waitFor(
    frame => frame.t === "snapshot" && frame.childId === undefined,
    "root snapshot",
    from,
    timeoutMs,
  );
  return { from, view, snapshot };
}

/** A started child session; `client` may be reassigned by a refresh test. */
export type ChildSession = {
  server: ChildServer;
  chatId: string;
  client: ChildClient;
  /** Start the ready child now (a no-op when already started). */
  start(options?: { env?: Record<string, string> }): Promise<void>;
  /** Open an extra connection this session's teardown closes with the rest. */
  connect(): Promise<ChildClient>;
  /** Close every connection and dispose the server (idempotent; hooks call it too). */
  dispose(): Promise<void>;
};

export type ChildSessionOptions = { timeoutMs?: number; autoStart?: boolean };

/** Installs the shared real-server child hooks: start a ready child before each
 *  test, close every connection and dispose the server after it. */
export function useChildSession(timeoutOrOptions: number | ChildSessionOptions = 120_000): ChildSession {
  const options = typeof timeoutOrOptions === "number" ? { timeoutMs: timeoutOrOptions } : timeoutOrOptions;
  const timeoutMs = options.timeoutMs ?? 120_000;
  const autoStart = options.autoStart ?? true;
  let state: { server: ChildServer; client: ChildClient; chatId: string } | undefined;
  const extraClients = new Set<ChildClient>();
  const start = async (startOptions: { env?: Record<string, string> } = {}): Promise<void> => {
    if (state !== undefined) return;
    state = await startReadyChild(startOptions);
  };
  const dispose = async (): Promise<void> => {
    const active = state;
    state = undefined;
    const sockets = [...extraClients];
    extraClients.clear();
    if (active !== undefined) sockets.push(active.client);
    for (const socket of sockets) socket.ws.close();
    await active?.server.dispose();
  };
  beforeEach(async function (this: Mocha.Context) {
    this.timeout(timeoutMs);
    if (autoStart) await start();
  });
  afterEach(async () => {
    await dispose();
  });
  const connect = async (): Promise<ChildClient> => {
    if (state === undefined) throw new Error("child session not started");
    const socket = await state.server.connect();
    extraClients.add(socket);
    return socket;
  };
  return {
    start,
    connect,
    dispose,
    get server() {
      if (state === undefined) throw new Error("child session not started");
      return state.server;
    },
    get chatId() {
      if (state === undefined) throw new Error("child session not started");
      return state.chatId;
    },
    set chatId(value: string) {
      if (state === undefined) throw new Error("child session not started");
      state.chatId = value;
    },
    set server(value: ChildServer) {
      if (state === undefined) throw new Error("child session not started");
      state.server = value;
    },
    get client() {
      if (state === undefined) throw new Error("child session not started");
      return state.client;
    },
    set client(value: ChildClient) {
      if (state === undefined) throw new Error("child session not started");
      state.client = value;
    },
  };
}
