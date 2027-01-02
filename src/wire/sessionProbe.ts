// GET /api/session wire contract: the server produces it and the web app
// consumes it without a cast. Pure: no DOM, vscode or node imports.

/** How the name of the session cookie begins; each server adds its own ending. */
export const SESSION_COOKIE_NAME = "schaltpult_session";

export type SessionLoginMethod = "password";

type SessionProbeBody =
  | { ok: true; loginMethods: SessionLoginMethod[] }
  | { error: "unauthorized"; loginMethods: SessionLoginMethod[] };

export function sessionProbeBody(authorized: boolean, loginMethods: readonly SessionLoginMethod[]): SessionProbeBody {
  return authorized
    ? { ok: true, loginMethods: [...loginMethods] }
    : { error: "unauthorized", loginMethods: [...loginMethods] };
}

/** The advertised login methods of a response body; undefined when the body
 * lacks the array, so the caller keeps its cached capability. */
export function parseSessionLoginMethods(body: unknown): SessionLoginMethod[] | undefined {
  if (body === null || typeof body !== "object" || !("loginMethods" in body)) return undefined;
  const methods = (body as { loginMethods?: unknown }).loginMethods;
  if (!Array.isArray(methods)) return undefined;
  return methods.filter((method): method is SessionLoginMethod => method === "password");
}
