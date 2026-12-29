// The Agents discovery/history channel fixture: the `smoke` history agent, its
// seeded-chat launcher, and the typed row readers shared by the four real-server
// agents suites.
import { join } from "node:path";
import { pidsOf } from "./serverWaits.js";
import {
  rowsOf,
  startUploadServer,
  type UploadClient,
  type UploadFrame,
  type UploadServer,
} from "./uploadServerHarness.js";
import { HISTORY_AGENT } from "./smokeAgents.js";

export { HISTORY_AGENT };
export const AGENTS_AGENT_NAME = "smoke";

export type AgentRow = Record<string, unknown>;
export type RowStatus = { tone?: unknown; text?: unknown };

export type AgentsServerOptions = {
  /** Caller-owned state root (shared with the marker path). */
  root: string;
  /** Extra environment for HISTORY_AGENT; HISTORY_MARKER defaults inside `root`. */
  env?: Record<string, string>;
};

export type AgentsTab = {
  server: UploadServer;
  client: UploadClient;
  chatId: string;
  chatPid: number;
};

export async function startAgentsServer(options: AgentsServerOptions): Promise<UploadServer> {
  const { root, env = {} } = options;
  return startUploadServer({
    agentScript: HISTORY_AGENT,
    root,
    env: { HISTORY_MARKER: join(root, "upload-marker.log"), ...env },
  });
}

/** Start the agents server, launch one seed chat to establish the capability
 *  record and consent, then return a fresh bound tab. */
export async function launchedAgentsTab(options: AgentsServerOptions): Promise<AgentsTab> {
  const server = await startAgentsServer(options);
  const chatClient = await server.connect();
  const { chatId } = await server.launch(chatClient);
  await server.waitForMarker(lines => lines.includes("initialize"), "chat initialize");
  await server.waitForChatReady(chatId);
  const client = await server.connect();
  await server.bindFresh(client);
  return { server, client, chatId, chatPid: lastPid(await server.markerLines()) };
}

/** The newest `pid:` marker pid. */
export function lastPid(lines: readonly string[]): number {
  const pids = pidsOf(lines);
  const pid = pids[pids.length - 1];
  if (pid === undefined) throw new Error("the fixture marked at least one pid");
  return pid;
}

export const agentsRows = (frame: UploadFrame): AgentRow[] => rowsOf(frame);

export const sessionRows = (rows: readonly AgentRow[]): AgentRow[] =>
  rows.filter(row => row.type === "session");

export const sessionIds = (rows: readonly AgentRow[]): string[] =>
  sessionRows(rows).map(row => String(row.sessionId));

export const sessionRow = (rows: readonly AgentRow[], sessionId: string): AgentRow | undefined =>
  rows.find(row => row.type === "session" && row.sessionId === sessionId);

export const consentRow = (rows: readonly AgentRow[], agent = AGENTS_AGENT_NAME): AgentRow | undefined =>
  rows.find(row => row.id === `agent:${agent}:consent`);

export const hintLabels = (rows: readonly AgentRow[]): string[] =>
  rows.filter(row => row.type === "hint").map(row => String(row.label));

/** The status text of the first row carrying one, or the named row's status. */
export function statusOf(rows: readonly AgentRow[]): string | undefined;
export function statusOf(rows: readonly AgentRow[], rowId: string): RowStatus | undefined;
export function statusOf(rows: readonly AgentRow[], rowId?: string): string | RowStatus | undefined {
  if (rowId !== undefined) {
    return rows.find(row => row.id === rowId)?.status as RowStatus | undefined;
  }
  for (const row of rows) {
    const status = row.status as { text?: unknown } | undefined;
    if (status !== undefined && typeof status.text === "string") return status.text;
  }
  return undefined;
}
