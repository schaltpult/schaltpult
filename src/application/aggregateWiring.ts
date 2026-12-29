// Aggregate seam wiring for ChatService: the presentation forwarders
// (detach-guarded), the live launch-definition seam, history metadata and the
// auth-handle / guarded-reconnect entry points every seam shares.

import { missingAgentDefinitionReason } from "../messages/missingAgentDefinition.js";
import {
  launchEntryOf,
  reconnectRefusalOf,
  type ReconnectRefusal,
} from "./launchAuthority.js";
import type { ChatAggregateDepsInput, ChatPublishedState, LaunchAgentDefinitionResolution } from "../chat/chatTypes.js";
import type { ChatRegistryEntry } from "../chat/chatRegistry.js";
import type { ChatAuthHandle } from "../connection/authFlow.js";
import type { UnsentWork } from "./unsentWork.js";
import type {
  AggregateViewSeams,
  ChatServiceDeps,
  ChatServiceEvents,
} from "./chatServiceTypes.js";
import { ReconnectRefusedError } from "./chatServiceTypes.js";

export type ChatPresentation = {
  makeView(chatId: string, agentName: string, cwd: string): AggregateViewSeams;
  events: ChatServiceEvents;
};

/** The unsent-work facts the aggregate seams read and update. */
export type AggregateUnsentPort = Pick<UnsentWork, "stateChanged" | "rowsChanged" | "beforeHandOver" | "sessionGone">;

export type AggregateWiringDeps = Pick<
  ChatServiceDeps,
  "catalog" | "consent" | "createHostDeps" | "auth" | "history" | "registry" | "log"
>;

export type AggregateWiringPorts = {
  readonly deps: AggregateWiringDeps;
  /** The current presentation attachment; undefined while detached. */
  attachment(): ChatPresentation | undefined;
  readonly unsent?: AggregateUnsentPort;
};

/** Run a presentation seam only while the captured attachment still owns the slot. */
export function forwardIfLive(live: () => boolean, run: () => void): void {
  if (live()) run();
}

export type AggregateWiring = {
  aggregateDeps(chatId: string, agentName: string, cwd: string): ChatAggregateDepsInput;
  reconnectGuarded(chatId: string): Promise<void>;
};

export function createAggregateWiring({ deps, attachment, unsent }: AggregateWiringPorts): AggregateWiring {
  /** Session-title metadata + activity ride the session-info seam. */
  function applyHistoryMeta(chatId: string): void {
    const meta = deps.registry.get(chatId);
    if (meta === undefined) return;
    const sessionId = meta.chat.state().sessionId;
    if (sessionId === undefined) return;
    const title = meta.chat.sessionTitle();
    if (title !== undefined) {
      deps.history?.onTitle(meta.agentName, meta.cwd, sessionId, title);
    }
    deps.history?.onActivity(meta.agentName, meta.cwd, sessionId);
  }

  /** The aggregate's establish() seam reads this live catalog answer. */
  function launchAgentDefinitionFor(agentName: string): LaunchAgentDefinitionResolution {
    const current = launchEntryOf(deps.catalog(), agentName);
    return current === undefined
      ? { kind: "missing", reason: missingAgentDefinitionReason(agentName) }
      : { kind: "available", agentDefinition: current.agentDefinition };
  }

  /** The one construction of the explicit refusal from the launch-authority answer. */
  function refusedError(refusal: ReconnectRefusal): ReconnectRefusedError {
    return new ReconnectRefusedError(refusal.reason, refusal.message, refusal.entry);
  }

  /**
   * A reconnect is a future launch. It resolves the
   * current effective agent definition and consent first; an absent agent definition or grant is
   * an explicit refusal and spawns nothing.
   */
  async function admitReconnect(chatId: string): Promise<ChatRegistryEntry> {
    const entry = deps.registry.get(chatId);
    if (entry === undefined) throw refusedError(reconnectRefusalOf(chatId, undefined)!);
    const refusal = reconnectRefusalOf(chatId, entry.agentName, deps.catalog(), deps.consent);
    if (refusal !== undefined) throw refusedError(refusal);
    // Never launch on a claimed-but-unwritten grant.
    if (deps.consent.flush !== undefined) await deps.consent.flush();
    return entry;
  }

  /** A refusal is logged here; the aggregate logs a failed launch or restore itself. */
  async function reconnectGuarded(chatId: string): Promise<void> {
    let entry: ChatRegistryEntry;
    try {
      entry = await admitReconnect(chatId);
    } catch (error) {
      deps.log.error(`chatService: reconnect refused for ${chatId}: ${String(error)}`);
      throw error;
    }
    deps.auth?.connectionReplaced?.(chatId);
    await entry.chat.reconnect();
  }

  /** What the sign-in flow drives for one chat; undefined once the chat is gone. */
  function authHandleFor(chatId: string): ChatAuthHandle | undefined {
    const entry = deps.registry.get(chatId);
    if (entry === undefined) return undefined;
    return {
      chatId,
      agentDefinition: entry.chat.agentDefinition(),
      cwd: entry.cwd,
      authMethods: entry.chat.authMethods(),
      applyAuthEvent: (event) => entry.chat.applyAuthEvent(event),
      // The flow owns attempt settlement and emits
      // authInitiated/authSucceeded/authFailed only for a live attempt.
      authenticate: (methodId) => entry.chat.authenticate(methodId),
      reconnect: () => reconnectGuarded(chatId),
      retryEstablishment: () => entry.chat.retryEstablishment(),
      retainedEstablishment: () => entry.chat.retainedEstablishment(),
      retainOnFailure: () => entry.chat.state().binding.state === "auth-required",
      close: () => deps.registry.close(chatId),
    };
  }

  function aggregateDeps(
    chatId: string,
    agentName: string,
    cwd: string,
  ): ChatAggregateDepsInput {
    const owner = attachment();
    if (owner === undefined) {
      throw new Error("chatService: presentation seams not attached");
    }
    const host = deps.createHostDeps(agentName, chatId);
    const view = owner.makeView(chatId, agentName, cwd);
    // The captured seams stay live only while THEIR attachment owns
    // the slot — detach (or replacement) silences them without touching the
    // host-side aggregate state.
    const live = () => attachment() === owner;
    return {
      ...host,
      // Establish() sees the service's live catalog, never a snapshot.
      resolveLaunchAgentDefinition: () => launchAgentDefinitionFor(agentName),
      emit: (env) => {
        forwardIfLive(live, () => view.emit(env));
      },
      onStateChange: (state: ChatPublishedState) => {
        unsent?.stateChanged(chatId);
        forwardIfLive(live, () => view.onStateChange(state));
      },
      onInteractionsChange: () => {
        forwardIfLive(live, () => view.onInteractionsChange());
      },
      onQueuedChange: (projection) => {
        forwardIfLive(live, () => view.onQueuedChange?.(projection));
      },
      onUnsentChange: () => unsent?.rowsChanged(chatId),
      beforeHandOver: (text) => unsent?.beforeHandOver(chatId, text),
      onQueuedDeliveryFailure: (failure) => {
        forwardIfLive(live, () => view.onQueuedDeliveryFailure?.(failure));
      },
      onSubagentsChange: (change) => {
        forwardIfLive(live, () => view.onSubagentsChange?.(change));
      },
      onChildOp: (env) => {
        forwardIfLive(live, () => view.onChildOp?.(env));
      },
      // Aggregate-internal queued delivery bypasses
      // submitPrompt — record the first-prompt history effects here so a
      // queued-first-prompt chat still gets onSessionNew.
      onQueuedSent: (info) => {
        deps.history?.onPrompt?.(agentName, cwd, info.sessionId, info.text);
        if (info.firstPrompt) {
          deps.history?.onSessionNew(agentName, cwd, info.sessionId, info.text);
        } else {
          deps.history?.onActivity(agentName, cwd, info.sessionId);
        }
      },
      onQueuedDelivery: (info) => deps.history?.onActivity(agentName, cwd, info.sessionId),
      onSessionInfo: (info) => {
        // Host-side application effects run regardless of presentation
        // liveness (same policy as onRpcError/onSessionGone) — only the
        // forwarding to the (possibly replaced) view is detach-guarded.
        applyHistoryMeta(chatId);
        forwardIfLive(live, () => view.onSessionInfo(info));
      },
      onTurnHealth: (health) => {
        forwardIfLive(live, () => view.onTurnHealth?.(health));
      },
      onHealthDismissal: (dismissed) => {
        forwardIfLive(live, () => view.onHealthDismissal?.(dismissed));
      },
      onOptionError: (configId, reason) => {
        forwardIfLive(live, () => view.onOptionError?.(configId, reason));
      },
      // Auth-required RPC errors pin the AuthController flow.
      onRpcError: (error) => {
        const handle = authHandleFor(chatId);
        if (handle !== undefined) deps.auth?.notifyRpcError(handle, error);
      },
      relaunch: () => reconnectGuarded(chatId),
      onSignInOffer: () => {
        const handle = authHandleFor(chatId);
        if (handle !== undefined) deps.auth?.offer?.(handle);
      },
      onSignInOfferWithdrawn: () => deps.auth?.withdrawOffer?.(chatId),
      onSessionGone: (sessionId) => {
        unsent?.sessionGone(chatId); // before the forget, which drops the session's texts
        // Prune the local history entry for the exact triple.
        deps.history?.forget?.(agentName, cwd, sessionId);
      },
    };
  }

  return { aggregateDeps, reconnectGuarded };
}
