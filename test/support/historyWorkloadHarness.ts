// 57-11: shared helpers for the history-workload suites — real server fixture
// assembly, session-row readers, the stop transaction and the timed-command
// measurement used by every workload case.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  latestAgents,
  rowsOf,
  startUploadServer,
  type UploadClient,
  type UploadFrame,
  type UploadProject,
  type UploadServer,
} from "./uploadServerHarness.js";
import { pidsOf } from "./serverWaits.js";
import { waitGone } from "./pids.js";
import { HISTORY_AGENT } from "./smokeAgents.js";

export const AGENT = "smoke";

/** Record every marker pid not recorded yet; returns the newly seen ones. */
export function recordPids(known: number[], lines: readonly string[]): number[] {
  const fresh = pidsOf(lines).filter(pid => !known.includes(pid));
  known.push(...fresh);
  return fresh;
}

type Row = Record<string, unknown>;

/** The live (agent-listed) session ids in snapshot order. */
export function liveIds(rows: readonly Row[]): string[] {
  return rows
    .filter(row => row.type === "session" && String(row.sessionId).startsWith("hist-session-"))
    .map(row => String(row.sessionId));
}

export function loadMoreRow(rows: readonly Row[]): Row | undefined {
  return rows.find(row => row.type === "load-more");
}

/** The ids of sessions listed by the agent, newest first: 120, 119, ... */
export const listedOrder = (total: number, count = total): string[] =>
  Array.from({ length: count }, (_, index) => `hist-session-${String(total - index).padStart(2, "0")}`);

/** Stop one chat through the shipped stop transaction (request, then confirm). */
export async function stopChat(server: UploadServer, client: UploadClient, chatId: string, project: UploadProject = server.project): Promise<void> {
  const from = client.frames.length;
  client.send({ command: "overview/close-request", projectId: project.projectId, chatId });
  const answer = await client.waitFor(
    frame => (frame.t === "stop/decision" || frame.t === "stop/stopped") && frame.chatId === chatId,
    "stop decision",
    from,
    30_000,
  );
  if (answer.t === "stop/decision") {
    const confirmed = client.frames.length;
    client.send({ command: "overview/close-confirm", projectId: project.projectId, chatId });
    await client.waitFor(frame => frame.t === "stop/stopped" && frame.chatId === chatId, "stop stopped", confirmed, 30_000);
  }
}

/** Send a command and time it to the first frame satisfying the predicate. */
export async function timed(
  client: UploadClient,
  send: () => void,
  predicate: (frame: UploadFrame) => boolean,
  label: string,
): Promise<number> {
  const from = client.frames.length;
  const started = performance.now();
  send();
  await client.waitFor(predicate, label, from, 30_000);
  return performance.now() - started;
}

export function report(label: string, payload: Record<string, unknown>): void {
  console.log(`PHASE57_WORKLOAD ${JSON.stringify({ case: label, ...payload })}`);
}

export const AGENT_BASE_ENV = {
  HISTORY_CAPS: "list,load,resume",
  HISTORY_SESSIONS: "120",
  HISTORY_PAGE: "20",
};

/** Start the real server over a caller-owned root (a restart reuses it). */
export function startWorkload(
  root: string,
  env: Record<string, string> = {},
  restartOf?: UploadProject,
): Promise<UploadServer> {
  return startUploadServer({
    agentScript: HISTORY_AGENT,
    root,
    ...(restartOf === undefined ? {} : { projectDir: restartOf.canonicalDir }),
    env: { HISTORY_MARKER: join(root, "upload-marker.log"), ...AGENT_BASE_ENV, ...env },
  });
}

/**
 * A real chat launch records the capability cache and the exact agent definition grant
 * for the project; stopping it leaves no running agent process behind.
 */
export async function seedProject(server: UploadServer, project: UploadProject, allPids: number[]): Promise<void> {
  const seed = await server.connect();
  try {
    const initializesBefore = (await server.markerLines()).filter(line => line === "initialize").length;
    const launched = await server.launch(seed);
    await server.waitForMarker(
      lines => lines.filter(line => line === "initialize").length > initializesBefore,
      "seed initialize",
    );
    // The marker only proves the request arrived; the host records the
    // capabilities when it processes the response. Stopping earlier leaves the
    // project without them and the expansion shows no live first page.
    await server.waitForCapabilities(AGENT);
    const fresh = recordPids(allPids, await server.markerLines());
    await stopChat(server, seed, launched.chatId, project);
    for (const pid of fresh) await waitGone(pid);
  } finally {
    seed.ws.close();
  }
}

export const REQUEST_FREE_LINES = /^(pid:\d+|agent-started|initialize|session-list .*|transport-closed)$/;

/** Marker lines gained since an index that are not initialize/list traffic. */
export function unexpectedLines(lines: readonly string[], from: number): string[] {
  return lines.slice(from).filter(line => !REQUEST_FREE_LINES.test(line));
}

export type Tab = { name: string; client: UploadClient; project: UploadProject; pid?: number };

export const liveCount = (tab: Tab): number => liveIds(latestAgents(tab.client) ?? []).length;

/** The replayed transcript items an open delivered for one chat, in rev order. */
export function replayedTexts(frames: readonly UploadFrame[], chatId: string): string[] {
  const texts: string[] = [];
  for (const frame of frames) {
    if (frame.t !== "op" || frame.chatId !== chatId) continue;
    const op = frame.op as { kind?: unknown; item?: { text?: unknown } } | undefined;
    if (op?.kind !== "append") continue;
    const text = op.item?.text;
    if (typeof text === "string" && text.startsWith("Replayed item ")) texts.push(text);
  }
  return texts;
}

export const REPLAY = 200;
export const expectedReplay = Array.from({ length: REPLAY }, (_, index) => `Replayed item ${index + 1}`);

export type PersistedEntry = { sessionId: string; title?: string; createdAt: number; lastActiveAt: number; cwd: string };

export async function readPersisted(root: string, project: UploadProject): Promise<{
  entries: PersistedEntry[];
  capabilities: Record<string, unknown> | undefined;
}> {
  const state = join(root, "state");
  const history = JSON.parse(await readFile(join(state, "history.json"), "utf8")) as {
    projects: Record<string, { agents: Record<string, PersistedEntry[]> }>;
  };
  const capabilities = JSON.parse(await readFile(join(state, "session-capabilities.json"), "utf8")) as {
    projects: Record<string, { agents: Record<string, Record<string, unknown>> }>;
  };
  return {
    entries: history.projects[project.projectId]?.agents[AGENT] ?? [],
    capabilities: capabilities.projects[project.projectId]?.agents[AGENT],
  };
}

export const sessionRowIds = (rows: readonly Row[]): string[] =>
  rows.filter(row => row.type === "session").map(row => String(row.sessionId));

export const hintLabels = (rows: readonly Row[]): string[] =>
  rows.filter(row => row.type === "hint").map(row => String(row.label));
