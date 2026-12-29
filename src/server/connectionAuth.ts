// One auth-flow subscription per bound project and the host-composed
// sign-in card replacement for one chat.

import type { StandaloneAuthDescription } from "./standaloneAuth.js";
import { buildAuthCard } from "./authCard.js";
import type { HostMessage } from "../wire/protocol.js";
import type { ConnectionState } from "./connectionState.js";
import type { ProjectRuntime } from "./projectTypes.js";

type ConnectionAuthCtx = {
  readonly conn: ConnectionState;
  pendingRuntime(): ProjectRuntime | undefined;
  post(message: HostMessage): void;
};

export function createConnectionAuth(ctx: ConnectionAuthCtx) {
  const { conn, pendingRuntime, post } = ctx;
  /** One auth-flow subscription per bound project (never per tab). */
  const authSubscriptions = new Map<string, () => void>();

  /**
   * One auth-flow subscription per bound project.
   * A flow change for a chat is projected only to connections whose focused
   * chat IS that chat — never broadcast to another chat or project.
   */
  function ensureAuthSubscribed(runtime: ProjectRuntime): void {
    if (conn.boundProjectId !== undefined && conn.boundProjectId !== runtime.projectId) return;
    if (authSubscriptions.has(runtime.projectId)) return;
    const auth = runtime.auth();
    if (auth === undefined) return;
    const unsubscribe = auth.subscribe((chatId, description) => {
      if (conn.lease !== "active") return;
      if (conn.view !== "show-chat" || conn.focusedChatId !== chatId) return;
      postAuthCard(chatId, description);
    });
    authSubscriptions.set(runtime.projectId, unsubscribe);
  }

  /**
   * A full replacement of the host-composed card for one chat. Manual
   * guidance and retention are recomputed from the live runtime handle on
   * every push; a retired flow projects the explicit `none` state so a live
   * chat never keeps a stale sign-in card.
   */
  function postAuthCard(chatId: string, description: StandaloneAuthDescription | undefined): void {
    if (conn.lease !== "active") return;
    const runtime = pendingRuntime();
    const entry = runtime?.application()?.registry.get(chatId);
    if (runtime === undefined || entry === undefined) return;
    post(buildAuthCard(chatId, description, { agentDefinition: () => entry.chat.agentDefinition(), cwd: entry.cwd }));
  }

  return { authSubscriptions, ensureAuthSubscribed, postAuthCard };
}
