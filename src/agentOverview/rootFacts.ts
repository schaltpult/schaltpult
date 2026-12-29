// The shared root-fact assembly for the native coordinator and the browser
// roots facts. Host-neutral: no vscode, DOM or node imports, but it does read
// the host-side session-binding fallback, so it must stay out of webview
// bundles (only hosts import it).

import type { ChatRegistryEntry } from "../chat/chatRegistry.js";
import type { LifecycleState } from "../connection/lifecycle.js";
import type { SessionBinding } from "../connection/sessionBinding.js";
import { provisionalBinding } from "../connection/sessionBinding.js";
import type { PendingInteraction } from "../wire/interactionTypes.js";
import type { OverviewTurnHealth } from "./contract.js";
import { pendingRequestKindsOf, type PendingRequest, type ProjectionInput } from "./projection.js";
import type { RootFacts } from "./rootsProjection.js";

/** A root's facts with the per-view transient state still to be merged by the
 * host: unread, a stop under way, and a local draft. */
export type SharedRootFacts = Omit<RootFacts, "stopping" | "unread" | "hasDraft">;

/** The host-resolved facts a root fact assembly starts from. */
export type RootFactSource = {
  userTitle?: string;
  sessionTitle?: string;
  ordinal: number;
  pendingInteractions?: readonly PendingInteraction[];
};

/** Host-specific value sources the shared assembly cannot derive itself. */
export type RootFactHooks = {
  displayName: string;
  creatingSession: boolean;
  pinned?: boolean;
  historicalTitle?: string;
  health?: OverviewTurnHealth;
};

/** Rows with a time of their own; not part of the ordinary queue. */
export function scheduledPromptCount(chat: Pick<ChatRegistryEntry["chat"], "queuedProjection">): number {
  return chat.queuedProjection().items.filter(item => item.state === "scheduled").length;
}

/** The one `projectCard` input assembly: an absent binding is the explicit
 * provisional state, never a second fallback at each call site. */
export function projectionInputOf(entry: {
  lifecycle: LifecycleState;
  turn: ProjectionInput["turn"];
  binding?: SessionBinding;
  creatingSession: boolean;
  stopping: boolean;
  pendingRequests: readonly PendingRequest[];
}): ProjectionInput {
  return {
    lifecycle: entry.lifecycle,
    turn: entry.turn,
    binding: entry.binding ?? provisionalBinding(),
    creatingSession: entry.creatingSession,
    stopping: entry.stopping,
    pendingRequests: entry.pendingRequests,
  };
}

/** Assemble one root's shared facts. Host-specific transient fields
 * (`stopping`, `unread`, `hasDraft`) and view-only additions (`permittedActions`,
 * children, generation) are merged by the caller after this. */
export function rootFactsFrom(
  entry: Pick<ChatRegistryEntry, "chatId" | "agentName" | "cwd" | "chat">,
  facts: RootFactSource,
  hooks: RootFactHooks,
): SharedRootFacts {
  const state = entry.chat.state();
  return {
    chatId: entry.chatId,
    agentName: entry.agentName,
    agentDisplayName: hooks.displayName,
    cwd: entry.cwd,
    lifecycle: state.lifecycle,
    turn: state.turn,
    binding: state.binding ?? provisionalBinding(),
    creatingSession: hooks.creatingSession,
    pendingRequests: pendingRequestKindsOf(facts.pendingInteractions, () => entry.chat.pendingInteractions()),
    ...(facts.userTitle !== undefined ? { userTitle: facts.userTitle } : {}),
    ...(facts.sessionTitle !== undefined ? { sessionTitle: facts.sessionTitle } : {}),
    ...(hooks.historicalTitle !== undefined ? { historicalTitle: hooks.historicalTitle } : {}),
    pinned: hooks.pinned === true,
    ordinal: facts.ordinal,
    queued: entry.chat.queuedProjection().count,
    scheduled: scheduledPromptCount(entry.chat),
    background: state.background.length,
    ...(hooks.health !== undefined ? { health: hooks.health } : {}),
    ...(state.lastActivityAt !== undefined ? { lastActivityAt: state.lastActivityAt } : {}),
    ...(state.sessionId !== undefined ? { sessionId: state.sessionId } : {}),
  };
}
