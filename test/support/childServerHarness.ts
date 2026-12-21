// 56-02: the real-server harness for child-subagent evidence tests. It is the
// upload harness (cookie bootstrap + WebSocket client + launch/marker helpers)
// pointed at the nested-child fixture agent, with child-oriented helper names.
// Every failure path disposes the server before rethrowing (AGENTS.md: never
// leak a child).
import assert from "node:assert/strict";
import { join } from "node:path";
import {
  startUploadServer,
  type UploadClient,
  type UploadFrame,
  type UploadProject,
  type UploadServer,
} from "./uploadServerHarness.js";
import { delay } from "./ticks.js";

/** The real fixture agent that announces nested children. */
export const SUBAGENT_SMOKE_AGENT = join(process.cwd(), "test/browser/webapp/support/subagentSmokeAgent.ts");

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
export async function startReadyChild(): Promise<{ server: ChildServer; client: ChildClient; chatId: string }> {
  const server = await startChildServer();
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
  from: number,
  timeoutMs: number,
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
): Promise<void> {
  const before = (await server.childMarkerLines()).filter(line => line.startsWith(marker)).length;
  const from = client.frames.length;
  send("chat/send", { text });
  await server.waitForChildMarker(
    lines => lines.filter(line => line.startsWith(marker)).length > before,
    `${marker} #${before + 1}`,
  );
  if (settle) await client.waitFor(frame => frame.t === "turn" && frame.ready === true, "turn ready", from);
}
