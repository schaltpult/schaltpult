// 57-07 (HIST-06): shared helpers for the explicit-reopen suites — seed a
// stored session, expand the agent listing, drive the stop transaction and
// read the shell's session rows from the uploaded frames.
import { join } from "node:path";
import {
  rowsOf,
  sessionIds,
  startUploadServer,
  type UploadClient,
  type UploadFrame,
  type UploadProject,
  type UploadServer,
} from "./uploadServerHarness.js";
import { HISTORY_AGENT } from "./smokeAgents.js";

export const AGENT = "smoke";

export function sessionRow(rows: Array<Record<string, unknown>>, sessionId: string): Record<string, unknown> | undefined {
  return rows.find(row => row.type === "session" && row.sessionId === sessionId);
}

export function loadMoreRow(rows: Array<Record<string, unknown>>): Record<string, unknown> | undefined {
  return rows.find(row => row.type === "load-more");
}

/** Stop one chat through the shipped stop transaction (request → confirm). */
export async function stopChat(server: UploadServer, client: UploadClient, chatId: string): Promise<void> {
  const projectId = server.project.projectId;
  const from = client.frames.length;
  client.send({ command: "overview/close-request", projectId, chatId });
  const answer = await client.waitFor(
    frame => (frame.t === "stop/decision" || frame.t === "stop/stopped") && frame.chatId === chatId,
    "stop decision",
    from,
    30_000,
  );
  if (answer.t === "stop/decision") {
    const confirmed = client.frames.length;
    client.send({ command: "overview/close-confirm", projectId, chatId });
    await client.waitFor(frame => frame.t === "stop/stopped" && frame.chatId === chatId, "stop stopped", confirmed, 30_000);
  }
}

/** Bind a fresh tab and expand the agent to its full listed set. */
export async function expandAll(server: UploadServer, client: UploadClient): Promise<UploadFrame> {
  await server.bindFresh(client);
  const projectId = server.project.projectId;
  const from = client.frames.length;
  client.send({ command: "agents/toggle-expand", projectId, agentName: AGENT });
  await client.waitFor(frame => frame.t === "agents" && sessionIds(rowsOf(frame)).length === 2, "first page", from, 30_000);
  const moreFrom = client.frames.length;
  client.send({ command: "agents/load-more", projectId, agentName: AGENT });
  return client.waitFor(
    frame => frame.t === "agents"
      && sessionIds(rowsOf(frame)).length === 3
      && loadMoreRow(rowsOf(frame)) === undefined,
    "all listed sessions",
    moreFrom,
    30_000,
  );
}

export function openCommand(project: UploadProject, sessionId: string): Record<string, unknown> {
  return {
    command: "agents/open-session",
    projectId: project.projectId,
    agentName: AGENT,
    cwd: project.canonicalDir,
    sessionId,
  };
}

export function statusTexts(rows: Array<Record<string, unknown>>): string[] {
  return rows
    .map(row => row.status as { text?: unknown } | undefined)
    .filter((status): status is { text?: unknown } => status !== undefined)
    .map(status => String(status.text ?? ""));
}

export function projectRuntime(server: UploadServer) {
  return server.runtime.server.projects.get(server.project.projectId)!;
}

/** Bind the tab and expand to the local rows, returning the snapshot that carries `sessionId`. */
export async function showRows(server: UploadServer, client: UploadClient, sessionId: string): Promise<string> {
  const token = await server.bindFresh(client);
  const from = client.frames.length;
  client.send({ command: "agents/toggle-expand", projectId: server.project.projectId, agentName: AGENT });
  await client.waitFor(
    frame => frame.t === "agents" && sessionIds(rowsOf(frame)).includes(sessionId),
    "the saved session row",
    from,
    30_000,
  );
  return token;
}

/** Seed one local metadata row (the browser's local tier reads this store). */
export function seedLocal(server: UploadServer, sessionId: string, title: string): void {
  projectRuntime(server).stores().history.upsert({
    agentName: AGENT,
    cwd: server.project.canonicalDir,
    sessionId,
    title,
  });
}

export function storedSessionIds(server: UploadServer): string[] {
  return projectRuntime(server).stores().history
    .entriesFor(AGENT, server.project.canonicalDir)
    .map(entry => entry.sessionId);
}

/** Seed one real chat (capabilities + consent), stop it, then seed a local row. */
export async function startStored(
  root: string,
  env: Record<string, string>,
  options: { sessions?: string; seed?: string } = {},
): Promise<{ server: UploadServer; client: UploadClient }> {
  const server = await startUploadServer({
    agentScript: HISTORY_AGENT,
    root,
    env: {
      HISTORY_MARKER: join(root, "upload-marker.log"),
      HISTORY_CAPS: "list,load,resume",
      ...(options.sessions === undefined ? {} : { HISTORY_SESSIONS: options.sessions }),
      ...env,
    },
  });
  try {
    const seed = await server.connect();
    const launched = await server.launch(seed);
    await server.waitForMarker(lines => lines.includes("initialize"), "seed initialize");
    await server.waitForChatReady(launched.chatId);
    // The marker only proves the request arrived; stopping before the host has
    // recorded the capabilities leaves the saved row "not known yet" and the
    // reopen refused as unsupported.
    await server.waitForCapabilities(AGENT);
    await stopChat(server, seed, launched.chatId);
    seed.ws.close();
    if (options.seed !== undefined) seedLocal(server, options.seed, "Saved session");
    const client = await server.connect();
    return { server, client };
  } catch (error) {
    await server.dispose().catch(() => {});
    throw error;
  }
}
