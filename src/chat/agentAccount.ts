// The agent's account on one chat's connection: the status it reports
// (`auth/status`, `auth/status_update`), the sign-in offer that follows from it, and
// sign-out. The status lives on the connection generation, so a reconnect starts
// without one. Account names, emails and organizations are never logged.

import { authAccountView, parseAuthStatus } from "../connection/authStatus.js";
import type { AuthMethodView } from "../connection/initializeTypes.js";
import type { AuthAccountView } from "../wire/protocol.js";
import { errorMessage } from "../util/errorMessage.js";
import type { ChatAggregateDeps, GenerationOwner } from "./chatTypes.js";

export type AgentAccountCtx = {
  chatId: string;
  deps: Pick<ChatAggregateDeps, "log" | "signInWithoutMethods" | "onSignInOffer" | "onSignInOfferWithdrawn">;
  current(): GenerationOwner | undefined;
  owns(owner: GenerationOwner): boolean;
  authMethods(): readonly AuthMethodView[];
  publishState(): void;
  redact(text: string): string;
};

export type AgentAccount = {
  /** The connection is initialized: ask for its status when it reports one. */
  connected(owner: GenerationOwner): void;
  /** `auth/status_update`. */
  updated(owner: GenerationOwner, raw: unknown): void;
  /** A sign-in method succeeded on this connection. */
  signedIn(owner: GenerationOwner): void;
  view(): AuthAccountView | null | undefined;
  requestSignIn(): void;
  signOut(): Promise<{ ok: true } | { ok: false; reason: string }>;
};

export function createAgentAccount(ctx: AgentAccountCtx): AgentAccount {
  const { deps, owns } = ctx;
  const tag = `[chat=${ctx.chatId}] agentAccount:`;
  let seen = false;
  const canSignIn = (): boolean => ctx.authMethods().length > 0 || deps.signInWithoutMethods === true;

  function apply(owner: GenerationOwner, raw: unknown): void {
    if (!owns(owner)) return;
    const next = parseAuthStatus(raw);
    if (next === undefined) {
      deps.log.warn(`${tag} malformed authentication status ignored`);
      return;
    }
    const previous = owner.authStatus;
    owner.authStatus = next;
    const settled = next.state === "authenticated" || next.state === "not_required";
    if (settled) owner.signedOutHere = false;
    if (JSON.stringify(previous) !== JSON.stringify(next)) {
      deps.log.debug(`${tag} authentication status ${next.state} (accounts=${next.accounts.length})`);
      ctx.publishState();
    }
    if (!owns(owner)) return;
    if (next.state === "unauthenticated" && previous?.state !== "unauthenticated") {
      if (owner.signedOutHere !== true && canSignIn()) deps.onSignInOffer?.();
    } else if (settled && previous?.state !== next.state) {
      deps.onSignInOfferWithdrawn?.();
    }
  }

  async function refresh(owner: GenerationOwner): Promise<void> {
    if (owner.capabilities?.authStatus !== true || owner.connection === undefined) return;
    try {
      apply(owner, await owner.connection.peer.authStatus(owner.cancellation.signal));
    } catch (error) {
      if (owns(owner)) deps.log.debug(`${tag} auth/status failed: ${ctx.redact(errorMessage(error))}`);
    }
  }

  function view(): AuthAccountView | null | undefined {
    const owner = ctx.current();
    const capabilities = owner !== undefined && owns(owner) ? owner.capabilities : undefined;
    if (capabilities?.authStatus !== true && capabilities?.authLogout !== true) return seen ? null : undefined;
    seen = true;
    return authAccountView(owner?.authStatus, {
      canSignIn: canSignIn(),
      canSignOut: capabilities.authLogout === true,
    });
  }

  return {
    connected: (owner) => { void refresh(owner); },
    updated(owner, raw) {
      if (owner.capabilities?.authStatus === true) apply(owner, raw);
    },
    signedIn(owner) {
      if (!owns(owner)) return;
      owner.signedOutHere = false;
      if (owner.capabilities?.authStatus === true) {
        void refresh(owner);
      } else if (owner.authStatus !== undefined) {
        // Without `auth/status` the only status is the one signOut() recorded.
        owner.authStatus = undefined;
        ctx.publishState();
      }
    },
    view,
    requestSignIn() {
      if (view()?.signIn === true) deps.onSignInOffer?.();
    },
    async signOut() {
      const owner = ctx.current();
      if (owner === undefined || !owns(owner) || owner.connection === undefined) {
        return { ok: false, reason: "this chat has no live connection" };
      }
      if (view()?.signOut !== true) return { ok: false, reason: "the agent does not offer sign-out now" };
      // Set first: the agent may report the new status before it answers.
      owner.signedOutHere = true;
      try {
        await owner.connection.peer.logout(owner.cancellation.signal);
      } catch (error) {
        owner.signedOutHere = false;
        const reason = ctx.redact(errorMessage(error));
        deps.log.warn(`${tag} logout failed: ${reason}`);
        return { ok: false, reason };
      }
      if (!owns(owner)) return { ok: true };
      deps.log.info(`${tag} signed out`);
      if (owner.capabilities?.authStatus === true) await refresh(owner);
      else apply(owner, { state: "unauthenticated" });
      return { ok: true };
    },
  };
}
