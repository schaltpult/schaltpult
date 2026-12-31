import type { IncomingMessage, ServerResponse } from "node:http";
import { canonicalDirectoryState } from "../files/directoryState.js";
import type { ProjectRuntimes } from "./projects.js";
import { projectRecordOf, type CatalogSnapshot, type ProjectCatalog } from "./projectCatalog.js";
import type { HistoryDocuments } from "./historyDocuments.js";
import type { AgentDefinitionResolver } from "./agentDefinitions.js";
import { advertisedOptionsField } from "./advertisedOptions.js";
import { toManagementSnapshot } from "./projectEvents.js";
import { toCatalogEntry } from "../discovery/catalog.js";
import { readGitHead } from "./gitBranch.js";
import { decodeWorktreeRequest } from "../wire/worktrees.js";
import type { GitView } from "./gitView.js";
import type { WorktreeManager } from "./worktreeManager.js";
import { isPlainObject } from "../util/guards.js";
import { readJsonBody, sendInvalid } from "./requestBody.js";
import { PROJECT_ID_SHAPE, TAB_ID_SHAPE, TAB_TOKEN_SHAPE } from "../wire/ids.js";

/** What one exact-route handler receives: the request, the response and the
 * shared JSON `send` (no-store headers). */
export interface RouteContext {
  req: IncomingMessage;
  res: ServerResponse;
  send: (status: number, body: string, type?: string) => void;
}
export type RouteHandler = (context: RouteContext) => void | Promise<void>;

/** One `/api/projects/:id/...` read, matched by its pathname regex. */
export type ProjectReadRoute = {
  pattern: RegExp;
  handler(context: RouteContext, projectId: string): Promise<void>;
};


/** The open/forget body contract — exactly one non-empty `projectId`. */
async function readProjectId(req: IncomingMessage): Promise<string | undefined> {
  // An aborted body is an invalid request, never a rejected request handler.
  const data = await readJsonBody(req, 4096, value =>
    isPlainObject(value) && Object.keys(value).length === 1
    && typeof value.projectId === "string" && value.projectId.length > 0);
  return data === undefined ? undefined : (data as { projectId: string }).projectId;
}

/** The pagehide beacon body — the tab context's project and
 * token. The token names a context inside an authorized session; it is never
 * a credential and never echoed or logged. The body is capped before parsing
 * so an oversized request is refused cheaply. */
const PAGEHIDE_BODY_LIMIT = 256;

function isPagehideBody(data: unknown): boolean {
  if (!isPlainObject(data)) return false;
  const keys = Object.keys(data);
  const allowed = keys.length === 2
    ? keys.every(key => key === "projectId" || key === "token")
    : keys.length === 3 && keys.every(key => key === "projectId" || key === "token" || key === "tabId");
  if (!allowed) return false;
  const { projectId, token, tabId } = data;
  if (typeof projectId !== "string" || !PROJECT_ID_SHAPE.test(projectId)) return false;
  if (typeof token !== "string" || !TAB_TOKEN_SHAPE.test(token)) return false;
  if (tabId !== undefined && (typeof tabId !== "string" || !TAB_ID_SHAPE.test(tabId))) return false;
  return true;
}

async function readPagehide(req: IncomingMessage): Promise<{ projectId: string; token: string; tabId?: string } | undefined> {
  const data = await readJsonBody(req, PAGEHIDE_BODY_LIMIT, isPagehideBody);
  if (data === undefined) return undefined;
  const { projectId, token, tabId } = data as { projectId: string; token: string; tabId?: string };
  return tabId === undefined ? { projectId, token } : { projectId, token, tabId };
}

function catalogJson(snapshot: CatalogSnapshot): Record<string, unknown> {
  if (snapshot.state === "error") {
    return { state: "error", diagnostics: snapshot.diagnostics, error: snapshot.error };
  }
  return { state: "ready", version: snapshot.version, diagnostics: snapshot.diagnostics };
}

/** The `/api/projects` routes (exact and regex) and the pagehide route. */
export function createProjectRoutes(deps: {
  catalog: ProjectCatalog;
  projects: ProjectRuntimes;
  historyDocuments: HistoryDocuments;
  agentDefinitions: Pick<AgentDefinitionResolver, "snapshot" | "diagnostics">;
  readGitHead?: typeof readGitHead;
  gitView: GitView;
  worktrees: WorktreeManager;
}): { routes: Record<string, RouteHandler>; projectReads: ProjectReadRoute[] } {
  const { catalog, projects, historyDocuments, agentDefinitions } = deps;
  const readHead = deps.readGitHead ?? readGitHead;
  const routes: Record<string, RouteHandler> = {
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
      const data = await readJsonBody(req, 4096, value =>
        isPlainObject(value) && typeof value.directory === "string" && Object.keys(value).length === 1);
      if (data === undefined) { sendInvalid(send); return; }
      const directory = (data as { directory: string }).directory;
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
      if (projectId === undefined) { sendInvalid(send); return; }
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
      if (projectId === undefined) { sendInvalid(send); return; }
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
    "POST /api/projects/worktrees": async ({ req, send }) => {
      const data = await readJsonBody(req, 8192, value => decodeWorktreeRequest(value) !== undefined);
      const request = decodeWorktreeRequest(data);
      if (request === undefined || !PROJECT_ID_SHAPE.test(request.projectId)) { sendInvalid(send); return; }
      const record = await projectRecordOf(catalog, request.projectId);
      if (record === undefined) { send(404, '{"error":"unknown project"}'); return; }
      const { id, canonicalDir } = record;
      send(200, JSON.stringify("create" in request ? await deps.worktrees.create(id, canonicalDir, request.create) : await deps.worktrees.remove(id, canonicalDir, request.remove)));
    },
    "POST /api/tab/pagehide": async ({ req, res, send }) => {
      // Mark the named context resumable. Known and unknown
      // tokens answer identically — the beacon is never an existence oracle.
      const beacon = await readPagehide(req);
      if (beacon === undefined) { sendInvalid(send); return; }
      projects.get(beacon.projectId)?.tabContexts().markPagehide(beacon.token, beacon.tabId);
      res.writeHead(204, { "Cache-Control": "no-store" });
      res.end();
      return;
    },
  };
  const projectReads: ProjectReadRoute[] = [
    {
      pattern: /^\/api\/projects\/([A-Za-z0-9_-]+)\/configuration$/,
      async handler({ send }, projectId) {
        // Validate the id against the catalog, never create a
        // runtime. A read is a read: nothing here activates or spawns.
        const record = await projectRecordOf(catalog, projectId);
        if (record === undefined) { send(404, '{"error":"unknown project"}'); return; }
        const effective = await agentDefinitions.snapshot(record.id);
        const store = await agentDefinitions.diagnostics();
        send(200, JSON.stringify({
          projectId: record.id,
          canonicalDir: record.canonicalDir,
          // Management projection: env, defining scope and per-layer revisions.
          entries: toManagementSnapshot(effective),
          ...advertisedOptionsField(
            (agentName) => historyDocuments.forProject(record.id).options.get(agentName),
            effective.map(entry => entry.name),
          ),
          source: store.source,
          store: { state: store.state },
          diagnostics: store.diagnostics,
        }));
      },
    },
    {
      pattern: /^\/api\/projects\/([A-Za-z0-9_-]+)\/branch$/,
      async handler({ send }, projectId) {
        const record = await projectRecordOf(catalog, projectId);
        if (record === undefined) { send(404, '{"error":"unknown project"}'); return; }
        const head = await readHead(record.canonicalDir);
        send(200, JSON.stringify(head === undefined ? { branch: null } : { branch: head.name, detached: head.detached }));
      },
    },
    {
      pattern: /^\/api\/projects\/([A-Za-z0-9_-]+)\/git$/,
      async handler({ send }, projectId) {
        const record = await projectRecordOf(catalog, projectId);
        if (record === undefined) { send(404, '{"error":"unknown project"}'); return; }
        send(200, JSON.stringify(await deps.gitView.status(record.id, record.canonicalDir)));
      },
    },
    {
      pattern: /^\/api\/projects\/([A-Za-z0-9_-]+)\/changes$/,
      async handler({ send }, projectId) {
        const record = await projectRecordOf(catalog, projectId);
        if (record === undefined) { send(404, '{"error":"unknown project"}'); return; }
        send(200, JSON.stringify(await deps.gitView.changes(record.id, record.canonicalDir)));
      },
    },
    {
      pattern: /^\/api\/projects\/([A-Za-z0-9_-]+)\/worktrees$/,
      async handler({ send }, projectId) {
        const record = await projectRecordOf(catalog, projectId);
        if (record === undefined) { send(404, '{"error":"unknown project"}'); return; }
        send(200, JSON.stringify(await deps.worktrees.list(record.id, record.canonicalDir)));
      },
    },
    {
      pattern: /^\/api\/projects\/([A-Za-z0-9_-]+)\/catalog$/,
      async handler({ send }, projectId) {
        // A saved-but-unopened project still resolves; no runtime needed.
        const record = await projectRecordOf(catalog, projectId);
        if (record === undefined) { send(404, '{"error":"unknown project"}'); return; }
        const effective = await agentDefinitions.snapshot(record.id);
        const store = await agentDefinitions.diagnostics();
        send(200, JSON.stringify({
          projectId: record.id,
          canonicalDir: record.canonicalDir,
          // Display-only projection: env values are the documented credential
          // slot and never belong in the browser (least privilege).
          entries: effective.map(toCatalogEntry),
          source: store.source,
          store: { state: store.state },
          diagnostics: store.diagnostics,
        }));
      },
    },
  ];
  return { routes, projectReads };
}
