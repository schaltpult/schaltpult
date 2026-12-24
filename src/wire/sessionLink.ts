// The address of a chat in the web app, and the POST /api/session/link wire
// contract: a signed-in client asks for a one-time token that signs a browser
// in. Pure: no DOM, vscode or node imports.

import { fieldsOf } from "../util/guards.js";

export const SESSION_LINK_PATH = "/api/session/link";

/** `origins`: where other computers reach the server; empty when they cannot. */
export type SessionLinkBody = { token: string; expiresInMs: number; origins: string[] };

function isHttpOrigin(value: unknown): value is string {
  try { return typeof value === "string" && value.startsWith("http://") && new URL(value).origin === value; } catch { return false; }
}

export function parseSessionLink(body: unknown): SessionLinkBody | undefined {
  const { token, expiresInMs, origins } = fieldsOf(body);
  return typeof token === "string" && /^[A-Za-z0-9_-]{43}$/.test(token) && typeof expiresInMs === "number" 
    ? { token, expiresInMs, origins: Array.isArray(origins) ? origins.filter(isHttpOrigin) : [] } : undefined;
}

/** Where the web app shows this project, and at once this chat of it. */
export function webAppPath(projectId: string, chatId?: string): string {
  return `/?project=${encodeURIComponent(projectId)}${chatId === undefined ? "" : `&chat=${encodeURIComponent(chatId)}`}`;
}
