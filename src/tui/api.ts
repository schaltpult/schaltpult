// The few HTTP requests outside a connection: sign-in and projects.

import type { ServerLink } from "./nodePorts.js";
import { parseSessionLoginMethods } from "../wire/sessionProbe.js";
import { parseSessionLink, SESSION_LINK_PATH, webAppPath } from "../wire/sessionLink.js";
import { fieldsOf, isPlainObject } from "../util/guards.js";
import { FORGET_PROJECT_IN_USE } from "../presentation/forgetProjectCopy.js";
import type { CatalogRecord } from "../client/agentChoices.js";
import type { Project } from "./client.js";

const TIMEOUT_MS = 15_000;

type SessionCheck = { signedIn: boolean; password: boolean };
export type SignInResult = { ok: true } | { ok: false; reason: string };
export type ListedProject = Project & { name: string; available: boolean; liveChats: number };

export async function checkSession(link: ServerLink): Promise<SessionCheck> {
  const response = await link.http("/api/session", { timeoutMs: TIMEOUT_MS });
  const methods = parseSessionLoginMethods(await response.json().catch(() => undefined));
  return { signedIn: response.ok, password: methods?.includes("password") === true };
}

export async function signInWithToken(link: ServerLink, token: string): Promise<SignInResult> {
  const response = await link.http("/api/session", { method: "POST", json: { token }, timeoutMs: TIMEOUT_MS });
  return response.ok ? { ok: true } : { ok: false, reason: "This login link was already used or belongs to an earlier server start." };
}

export async function signInWithPassword(link: ServerLink, username: string, password: string): Promise<SignInResult> {
  const response = await link.http("/api/session/password", { method: "POST", json: { username, password }, timeoutMs: TIMEOUT_MS });
  if (response.ok) return { ok: true };
  if (response.status === 429) {
    const wait = fieldsOf(await response.json().catch(() => undefined)).retryAfterMs;
    const seconds = typeof wait === "number" ? Math.max(1, Math.ceil(wait / 1000)) : undefined;
    return { ok: false, reason: seconds === undefined ? "Too many attempts. Try again later." : `Too many attempts. Try again in ${seconds} s.` };
  }
  return { ok: false, reason: response.status === 401 ? "Wrong username or password." : `The server refused the sign-in (${response.status}).` };
}

/** A chat, or only its project, at every address of the server; the first is
 * the one this client uses. One token signs one browser in. */
export async function browserLink(link: ServerLink, projectId: string, chatId?: string): Promise<string[]> {
  const response = await link.http(SESSION_LINK_PATH, { method: "POST", timeoutMs: TIMEOUT_MS });
  if (response.status === 404) throw new Error("This server is too old for it. Update the server.");
  const issued = response.ok ? parseSessionLink(await response.json().catch(() => undefined)) : undefined;
  if (issued === undefined) throw new Error(`The server gave no sign-in link (${response.status}).`);
  return [...new Set([link.origin, ...issued.origins])].map(origin => `${origin}${webAppPath(projectId, chatId)}#${issued.token}`);
}

export async function listProjects(link: ServerLink): Promise<ListedProject[]> {
  const response = await link.http("/api/projects", { timeoutMs: TIMEOUT_MS });
  if (!response.ok) throw new Error(`The project list is not available (${response.status}).`);
  const listed = fieldsOf(await response.json()).projects;
  if (!Array.isArray(listed)) return [];
  return listed.flatMap((entry: unknown): ListedProject[] => {
    if (!isPlainObject(entry) || typeof entry.id !== "string" || typeof entry.canonicalDir !== "string") return [];
    return [{
      projectId: entry.id,
      canonicalDir: entry.canonicalDir,
      name: typeof entry.displayName === "string" ? entry.displayName : entry.canonicalDir,
      available: entry.directory === "available",
      liveChats: typeof entry.liveChats === "number" ? entry.liveChats : 0,
    }];
  });
}

const REFUSALS: Readonly<Record<string, string>> = {
  "not-absolute": "Give the full path, starting with /.",
  "not-found": "This directory does not exist.",
  "not-directory": "This is not a directory.",
  "project-missing": "The directory of this project no longer exists.",
  "unknown-project": "This project was removed from the list.",
};

async function projectOf(response: Awaited<ReturnType<ServerLink["http"]>>): Promise<Project> {
  const body = fieldsOf(await response.json().catch(() => undefined));
  if (response.ok && typeof body.projectId === "string" && typeof body.canonicalDir === "string") {
    return { projectId: body.projectId, canonicalDir: body.canonicalDir };
  }
  const reason = typeof body.error === "string" ? body.error : String(response.status);
  throw new Error(REFUSALS[reason] ?? `The project could not be opened (${reason}).`);
}

export async function openProject(link: ServerLink, projectId: string): Promise<Project> {
  return projectOf(await link.http("/api/projects/open", { method: "POST", json: { projectId }, timeoutMs: TIMEOUT_MS }));
}

export async function openDirectory(link: ServerLink, directory: string): Promise<Project> {
  return projectOf(await link.http("/api/projects/select", { method: "POST", json: { directory }, timeoutMs: TIMEOUT_MS }));
}

export type ForgetProjectResult = { readonly ok: true } | { readonly ok: false; readonly reason: string };

export async function forgetProject(link: ServerLink, projectId: string): Promise<ForgetProjectResult> {
  const response = await link.http("/api/projects/forget", { method: "POST", json: { projectId }, timeoutMs: TIMEOUT_MS });
  if (response.ok) return { ok: true };
  const body = fieldsOf(await response.json().catch(() => undefined));
  const error = typeof body.error === "string" ? body.error : "";
  if (response.status === 409 || error === "project-in-use") return { ok: false, reason: FORGET_PROJECT_IN_USE };
  if (response.status === 404 || error === "unknown-project") return { ok: false, reason: REFUSALS["unknown-project"]! };
  if (error === "catalog-error") return { ok: false, reason: "The project list is not readable." };
  if (error === "write-failed") return { ok: false, reason: "The project list could not be written." };
  return { ok: false, reason: `The project could not be forgotten (${response.status}).` };
}

/** The agents this project can start. */
export async function listAgents(link: ServerLink, projectId: string): Promise<CatalogRecord[]> {
  const response = await link.http(`/api/projects/${encodeURIComponent(projectId)}/catalog`, { timeoutMs: TIMEOUT_MS });
  if (!response.ok) throw new Error(`The agent list is not available (${response.status}).`);
  const { entries } = fieldsOf(await response.json());
  return Array.isArray(entries) ? entries as CatalogRecord[] : [];
}

/** Wait until another server process answers at this address. */
export async function waitForRestart(link: ServerLink, runtime: string | undefined, timeoutMs: number): Promise<boolean> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    await new Promise(resolve => setTimeout(resolve, 250));
    const tag = await link.runtimeTag(2000).catch(() => undefined);
    if (tag !== undefined && tag !== runtime) return true;
  }
  return false;
}
