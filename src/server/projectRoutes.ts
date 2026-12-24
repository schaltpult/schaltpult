import type { IncomingMessage, ServerResponse } from "node:http";
import { canonicalDirectoryState } from "../files/directoryState.js";
import type { ProjectRuntimes } from "./projects.js";
import type { CatalogSnapshot, ProjectCatalog } from "./projectCatalog.js";
import type { HistoryDocuments } from "./historyDocuments.js";
import { isPlainObject } from "../util/guards.js";
import { readBoundedBody } from "./requestBody.js";

/** What one exact-route handler receives: the request, the response and the
 * shared JSON `send` (no-store headers). */
export interface RouteContext {
  req: IncomingMessage;
  res: ServerResponse;
  send: (status: number, body: string, type?: string) => void;
}
export type RouteHandler = (context: RouteContext) => void | Promise<void>;


/** The open/forget body contract — exactly one non-empty `projectId`. */
async function readProjectId(req: IncomingMessage): Promise<string | undefined> {
  let body: Buffer | undefined;
  // An aborted body is an invalid request, never a rejected request handler.
  try { body = await readBoundedBody(req, 4096); } catch { return undefined; }
  if (body === undefined) return undefined;
  let data: unknown;
  try { data = JSON.parse(body.toString("utf8")); } catch { return undefined; }
  if (!isPlainObject(data) || Object.keys(data).length !== 1) return undefined;
  const projectId = data.projectId;
  return typeof projectId === "string" && projectId.length > 0 ? projectId : undefined;
}

/** The pagehide beacon body — the tab context's project and
 * token. The token names a context inside an authorized session; it is never
 * a credential and never echoed or logged. The body is capped before parsing
 * so an oversized request is refused cheaply. */
const PAGEHIDE_BODY_LIMIT = 256;
const TAB_TOKEN_SHAPE = /^[A-Za-z0-9_-]{22}$/;
const PROJECT_ID_SHAPE = /^[A-Za-z0-9_-]+$/;
/** The beacon's optional per-connection identity. */
const TAB_ID_SHAPE = /^[A-Za-z0-9_-]{1,64}$/;

async function readPagehide(req: IncomingMessage): Promise<{ projectId: string; token: string; tabId?: string } | undefined> {
  let body: Buffer | undefined;
  try { body = await readBoundedBody(req, PAGEHIDE_BODY_LIMIT); } catch { return undefined; }
  if (body === undefined) return undefined;
  let data: unknown;
  try { data = JSON.parse(body.toString("utf8")); } catch { return undefined; }
  if (!isPlainObject(data)) return undefined;
  const keys = Object.keys(data);
  const allowed = keys.length === 2
    ? keys.every(key => key === "projectId" || key === "token")
    : keys.length === 3 && keys.every(key => key === "projectId" || key === "token" || key === "tabId");
  if (!allowed) return undefined;
  const { projectId, token, tabId } = data;
  if (typeof projectId !== "string" || !PROJECT_ID_SHAPE.test(projectId)) return undefined;
  if (typeof token !== "string" || !TAB_TOKEN_SHAPE.test(token)) return undefined;
  if (tabId !== undefined && (typeof tabId !== "string" || !TAB_ID_SHAPE.test(tabId))) return undefined;
  return tabId === undefined ? { projectId, token } : { projectId, token, tabId };
}

function catalogJson(snapshot: CatalogSnapshot): Record<string, unknown> {
  if (snapshot.state === "error") {
    return { state: "error", diagnostics: snapshot.diagnostics, error: snapshot.error };
  }
  return { state: "ready", version: snapshot.version, diagnostics: snapshot.diagnostics };
}

/** The `/api/projects` and pagehide routes, keyed by `METHOD pathname`. */
export function createProjectRoutes(deps: { catalog: ProjectCatalog; projects: ProjectRuntimes; historyDocuments: HistoryDocuments }): Record<string, RouteHandler> {
  const { catalog, projects, historyDocuments } = deps;
  return {
    "GET /api/projects": async ({ send }) => {
      const snapshot = await catalog.load();
      const records = snapshot.state === "ready" ? snapshot.projects : [];
      const listed = await Promise.all(records.map(async (record) => {
        const runtime = projects.get(record.id);
        return {
          ...record,
          directory: await canonicalDirectoryState(record.canonicalDir),
          selected: runtime !== undefined,
          active: runtime?.lifecycle() === "active",
          liveChats: runtime?.application()?.registry.all().length ?? 0,
        };
      }));
      send(200, JSON.stringify({ catalog: catalogJson(snapshot), projects: listed }));
      return;
    },
    "POST /api/projects/select": async ({ req, send }) => {
      const body = await readBoundedBody(req, 4096);
      if (body === undefined) { send(400, '{"error":"invalid request"}'); return; }
      let data: unknown;
      try { data = JSON.parse(body.toString("utf8")); } catch { send(400, '{"error":"invalid request"}'); return; }
      if (!isPlainObject(data) || typeof data.directory !== "string" || Object.keys(data).length !== 1) { send(400, '{"error":"invalid request"}'); return; }
      const directory = data.directory;
      const selection = await projects.select(directory);
      if (!selection.ok) {
        if (selection.reason === "catalog-error" || selection.reason === "catalog-write-failed") {
          send(500, JSON.stringify({ error: selection.reason, diagnostic: selection.diagnostic }));
          return;
        }
        send(400, JSON.stringify({ error: selection.reason }));
        return;
      }
      send(200, JSON.stringify({ projectId: selection.projectId, canonicalDir: selection.canonicalDir, existed: selection.existed }));
      return;
    },
    "POST /api/projects/open": async ({ req, send }) => {
      const projectId = await readProjectId(req);
      if (projectId === undefined) { send(400, '{"error":"invalid request"}'); return; }
      const opened = await projects.open(projectId);
      if (!opened.ok) {
        const status = opened.reason === "unknown-project" ? 404 : opened.reason === "project-missing" ? 409 : 500;
        send(status, JSON.stringify({ error: opened.reason }));
        return;
      }
      const { record } = opened;
      send(200, JSON.stringify({
        projectId: record.id,
        displayName: record.displayName,
        chosenPath: record.chosenPath,
        canonicalDir: record.canonicalDir,
        createdAt: record.createdAt,
        lastOpenedAt: record.lastOpenedAt,
        persisted: opened.persisted,
        ...(opened.diagnostic !== undefined ? { diagnostic: opened.diagnostic } : {}),
      }));
      return;
    },
    "POST /api/projects/forget": async ({ req, send }) => {
      const projectId = await readProjectId(req);
      if (projectId === undefined) { send(400, '{"error":"invalid request"}'); return; }
      const outcome = await projects.forget(projectId);
      if (!outcome.ok) {
        const status = outcome.reason === "unknown-project" ? 404 : outcome.reason === "project-in-use" ? 409 : 500;
        send(status, JSON.stringify({ error: outcome.reason }));
        return;
      }
      // The project namespace leaves every durable document only after
      // the catalog write succeeded, and before the caller answers. The project
      // IS forgotten either way (a retry would 404), so a failed document drop
      // stays a 200 that says so: its slices may still be on disk.
      const dropped = await historyDocuments.dropProject(projectId);
      send(200, JSON.stringify(dropped.ok ? { ok: true } : { ok: true, historyDropped: false }));
      return;
    },
    "POST /api/tab/pagehide": async ({ req, res, send }) => {
      // Mark the named context resumable. Known and unknown
      // tokens answer identically — the beacon is never an existence oracle.
      const beacon = await readPagehide(req);
      if (beacon === undefined) { send(400, '{"error":"invalid request"}'); return; }
      projects.get(beacon.projectId)?.tabContexts().markPagehide(beacon.token, beacon.tabId);
      res.writeHead(204, { "Cache-Control": "no-store" });
      res.end();
      return;
    },
  };
}
