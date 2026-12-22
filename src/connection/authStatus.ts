// The agent's reported authentication status (`auth/status`, `auth/status_update`):
// the guard over the untrusted payload and the one projection both hosts show.
// Accounts are display-only: they never decide whether the user must sign in, and
// name, email and organization are never logged. Pure: types only.

import type { AuthAccountView } from "../wire/protocol.js";
import { isPlainObject } from "../util/guards.js";

export type AuthState = "authenticated" | "unauthenticated" | "not_required" | "unknown";

export type AuthAccount = {
  label: string;
  active: boolean;
  description?: string;
  name?: string;
  email?: string;
  organization?: string;
};

/** One complete snapshot; the next one replaces it. */
export type AuthStatus = { state: AuthState; accounts: AuthAccount[] };

const KNOWN_STATES: ReadonlySet<string> = new Set<AuthState>(["authenticated", "unauthenticated", "not_required", "unknown"]);
const MAX_ACCOUNTS = 10;
const MAX_FIELD = 120;

function fieldText(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.replace(/\s+/g, " ").trim().slice(0, MAX_FIELD);
  return text.length > 0 ? text : undefined;
}

/** Undefined = not a status at all. A state this client does not know is `unknown`. */
export function parseAuthStatus(raw: unknown): AuthStatus | undefined {
  if (!isPlainObject(raw) || typeof raw.state !== "string") return undefined;
  const state = KNOWN_STATES.has(raw.state) ? (raw.state as AuthState) : "unknown";
  const accounts: AuthAccount[] = [];
  for (const entry of Array.isArray(raw.accounts) ? raw.accounts : []) {
    if (accounts.length === MAX_ACCOUNTS) break;
    if (!isPlainObject(entry)) continue;
    const label = fieldText(entry.label);
    if (label === undefined) continue;
    const description = fieldText(entry.description);
    const name = fieldText(entry.name);
    const email = fieldText(entry.email);
    const organization = fieldText(entry.organization);
    accounts.push({
      label,
      active: entry.active === true,
      ...(description !== undefined ? { description } : {}),
      ...(name !== undefined ? { name } : {}),
      ...(email !== undefined ? { email } : {}),
      ...(organization !== undefined ? { organization } : {}),
    });
  }
  return { state, accounts };
}

const STATE_TEXT: Record<AuthState, string> = {
  authenticated: "Signed in",
  unauthenticated: "Not signed in",
  not_required: "No sign-in needed",
  unknown: "Sign-in status unknown",
};

/** What the account menu shows. `canSignIn`: a sign-in method is advertised;
 * `canSignOut`: the agent accepts a logout request. */
export function authAccountView(
  status: AuthStatus | undefined,
  offers: { canSignIn: boolean; canSignOut: boolean },
): AuthAccountView {
  const state = status?.state ?? "unknown";
  const accounts = status?.accounts ?? [];
  const inUse = accounts.some((account) => account.active) ? accounts.filter((account) => account.active) : accounts;
  return {
    text: STATE_TEXT[state],
    accounts: inUse.map((account) => ({
      label: account.label,
      detail: [account.description, account.name, account.email, account.organization]
        .filter((part) => part !== undefined)
        .join(" · "),
    })),
    signIn: offers.canSignIn && state === "unauthenticated",
    signOut: offers.canSignOut && (state === "authenticated" || state === "unknown"),
  };
}
