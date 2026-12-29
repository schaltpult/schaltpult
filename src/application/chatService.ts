// The chat application service. Owns start/open/submit/
// close operation state and the aggregate application effects (auth routing,
// session-gone prune, session metadata). Presentation stays in the panel:
// the service never consults webview visibility or view state — pane
// disposal does not cancel application intent; close does.
//
// The public types live in chatServiceTypes.ts and are re-exported here;
// aggregate seam wiring lives in aggregateWiring.ts, title/pin history policy
// in chatTitles.ts.

import type { CatalogEntry } from "../discovery/catalog.js";
import { resolveLaunchTarget } from "./launchAuthority.js";
import type { ChatRegistryEntry } from "../chat/chatRegistry.js";
import { errorMessage } from "../util/errorMessage.js";
import { createSubmissionFlow } from "./submissionFlow.js";
import { createUnsentWork } from "./unsentWork.js";
import { createAggregateWiring, type ChatPresentation } from "./aggregateWiring.js";
import { pinChat, renameChat } from "./chatTitles.js";
import {
  ReconnectRefusedError,
  type ChatService,
  type ChatServiceDeps,
  type ChatTitles,
  type CloseConversationOutcome,
  type ForkConversationOutcome,
  type OpenSessionOutcome,
  type ReconnectConsentOutcome,
  type SessionRef,
  type StartOutcome,
} from "./chatServiceTypes.js";

export type {
  AggregateViewSeams,
  ChatService,
  ChatServiceDeps,
  ChatServiceEvents,
  ChatTitles,
  CloseConversationOutcome,
  ForkConversationOutcome,
  HostAggregateDeps,
  OpenSessionOutcome,
  ReconnectConsentOutcome,
  SessionRef,
  StartOutcome,
} from "./chatServiceTypes.js";
export { ReconnectRefusedError } from "./chatServiceTypes.js";

/**
 * Shared reconnect entry for hosts with a consent surface: the guarded
 * reconnect first; a `consent-required` refusal asks the host to show consent
 * for the current definition (`requestConsent` resolves true only after the
 * grant is durable) and, once granted, reconnects the SAME chat. Any other
 * refusal or failed retry is returned for the host's notice.
 */
export async function reconnectWithConsent(
  service: Pick<ChatService, "reconnect">,
  chatId: string,
  requestConsent: (entry: CatalogEntry) => Promise<boolean>,
): Promise<ReconnectConsentOutcome> {
  try {
    await service.reconnect(chatId);
    return { status: "reconnected" };
  } catch (error) {
    if (
      !(error instanceof ReconnectRefusedError) ||
      error.reason !== "consent-required" ||
      error.entry === undefined
    ) {
      return { status: "failed", error };
    }
    if (!(await requestConsent(error.entry))) return { status: "declined" };
    try {
      await service.reconnect(chatId);
      return { status: "reconnected" };
    } catch (retryError) {
      return { status: "failed", error: retryError };
    }
  }
}

export function createChatService(deps: ChatServiceDeps): ChatService {
  type Attachment = {
    id: number;
    presentation: ChatPresentation;
  };
  let attachment: Attachment | undefined;
  let attachmentSeq = 0;
  let counter = 0;
  const nextChatId = () => `chat-${Date.now().toString(36)}-${++counter}`;
  const flow = createSubmissionFlow(deps);
  const unsent = deps.unsent === undefined ? undefined : createUnsentWork({
    store: deps.unsent, registry: deps.registry, restoreRows: flow.restoreRows,
  });
  if (unsent !== undefined) {
    // For the service's lifetime, like the registry itself.
    deps.registry.onChatsChange(({ entries }) => unsent.chatsChanged(new Set(entries.map(entry => entry.chatId))));
  }

  const wiring = createAggregateWiring({
    deps,
    attachment: () => attachment?.presentation,
    ...(unsent === undefined ? {} : { unsent }),
  });
  const { aggregateDeps, reconnectGuarded } = wiring;

  async function startConversation(
    entry: CatalogEntry,
    opts?: { cwdDir?: string; guard?(): boolean },
  ): Promise<StartOutcome> {
    const cwd =
      opts?.cwdDir !== undefined ? { dir: opts.cwdDir } : await deps.resolveCwd();
    const target = resolveLaunchTarget(deps.catalog(), deps.consent, entry.name);
    if (target.kind === "unknown-agent") return { status: "unknown-agent" };
    if (target.kind === "consent-required") return { status: "consent-required", entry: target.entry };
    const current = target.entry;
    if ("aborted" in cwd) return { status: "cancelled" };
    // The caller's epoch guard decides whether this start is still the
    // newest flow — a newer host transition wins before anything registers.
    if (opts?.guard !== undefined && !opts.guard()) return { status: "stale" };
    const chatId = nextChatId();
    // Registration is synchronous; chatRegistered fires before any await so
    // the presenter can focus while establishment is still in flight.
    const registered = deps.registry.register({
      agentDefinition: current.agentDefinition,
      cwd: cwd.dir,
      chatId,
      agentName: current.name,
      deps: aggregateDeps(chatId, current.name, cwd.dir),
    });
    unsent?.opened(chatId);
    attachment?.presentation.events.chatRegistered(chatId, current.name, cwd.dir);
    try {
      await registered.chat.start();
      return { status: "started", chatId };
    } catch (error) {
      deps.log.error(`chatService: chat start failed: ${registered.chat.redactText(errorMessage(error))}`);
      unsent?.failed(chatId); // before the teardown empties the queue
      await registered.chat.dispose();
      await deps.registry.close(chatId);
      return { status: "failed", chatId, error };
    }
  }

  async function beginExistingOpen(
    entry: CatalogEntry,
    ref: SessionRef & { via: "load" | "resume" },
  ): Promise<ChatRegistryEntry> {
    const chatId = nextChatId();
    const registered = deps.registry.register({
      agentDefinition: entry.agentDefinition,
      cwd: ref.cwd,
      chatId,
      agentName: entry.name,
      deps: aggregateDeps(chatId, entry.name, ref.cwd),
    });
    unsent?.opened(chatId, ref.sessionId);
    // The opening caller owns these two hooks. They run beside the
    // project-wide events, and a throwing hook never changes the outcome.
    const notify = (hook: (() => void) | undefined): void => {
      try {
        hook?.();
      } catch (error) {
        // A throwing hook is deliberately contained so the open outcome is unchanged.
        deps.log.warn(`chatService: open hook failed: ${String(error)}`);
      }
    };
    notify(() => ref.onRegistered?.(chatId));
    attachment?.presentation.events.chatRegistered(chatId, entry.name, ref.cwd);
    attachment?.presentation.events.loadOverlay(chatId, true, ref.label);
    notify(() => ref.onOverlay?.(chatId, true));
    try {
      if (ref.via === "load") await registered.chat.loadExisting(ref.sessionId);
      else await registered.chat.resumeExisting(ref.sessionId);
      attachment?.presentation.events.loadOverlay(chatId, false);
      notify(() => ref.onOverlay?.(chatId, false));
      return deps.registry.get(chatId)!;
    } catch (error) {
      attachment?.presentation.events.loadOverlay(chatId, false);
      notify(() => ref.onOverlay?.(chatId, false));
      deps.log.debug(
        `chatService: session reopen failed for ${ref.sessionId}: ${String(error)}`,
      );
      const still = deps.registry.get(chatId);
      const binding = still?.chat.state().binding;
      if (
        still !== undefined &&
        still.chat.state().binding.state === "auth-required"
      ) {
        // Auth owns the failure — the tab and rolled-back transcript stay
        // inspectable; the auth card owns the retry.
        return still;
      }
      if (
        still !== undefined &&
        still.chat.state().lifecycle.phase === "ready"
      ) {
        // Failed after establish — rollback + error item already live on
        // the aggregate; the chat is retained, visibly failed.
        return still;
      }
      unsent?.failed(chatId);
      await registered.chat.dispose();
      await deps.registry.close(chatId);
      const reason =
        binding?.state === "failed-open" &&
        (binding.reason === "gone" || binding.reason === "unsupported")
          ? binding.reason
          : undefined;
      // Wrap instead of mutating a foreign error: a non-object throw keeps
      // its identity via `cause`, and serviceReason stays on this layer's
      // own error.
      throw Object.assign(new Error(String(error), { cause: error }), {
        serviceReason: reason,
      });
    }
  }

  async function openSession(ref: SessionRef): Promise<OpenSessionOutcome> {
    const live = deps.registry.findBySession(
      ref.agentName,
      ref.cwd,
      ref.sessionId,
    );
    if (live !== undefined) {
      // One tab, one process — even running or crashed (zero-RPC switch).
      return { status: "focused", chatId: live.chatId };
    }
    if (ref.via === "none") return { status: "unsupported" };
    const target = resolveLaunchTarget(deps.catalog(), deps.consent, ref.agentName);
    if (target.kind === "unknown-agent") return { status: "unknown-agent" };
    if (target.kind === "consent-required") return { status: "consent-required", entry: target.entry };
    const entry = target.entry;
    try {
      const settled = await deps.registry.reserveBySession(
        ref.agentName,
        ref.cwd,
        ref.sessionId,
        () =>
          beginExistingOpen(entry, ref as SessionRef & { via: "load" | "resume" }),
      );
      // Retention is a domain fact, derived from the settled entry — the
      // auth card (auth-required binding) or a post-establish rollback
      // (ready with a failed-open binding) keep the chat inspectable.
      const state = settled.chat.state();
      if (state.binding?.state === "auth-required") {
        return {
          status: "kept",
          chatId: settled.chatId,
          reason: "authentication-required",
        };
      }
      if (
        state.lifecycle.phase === "ready" &&
        state.binding?.state === "failed-open"
      ) {
        return { status: "kept", chatId: settled.chatId, reason: "established" };
      }
      return { status: "opened", chatId: settled.chatId };
    } catch (error) {
      const reason = (error as { serviceReason?: "gone" | "unsupported" })
        .serviceReason;
      return { status: "failed", error, ...(reason !== undefined ? { reason } : {}) };
    }
  }



  async function forkConversation(
    chatId: string,
    { rowId, ...open }: Parameters<ChatService["forkConversation"]>[1],
  ): Promise<ForkConversationOutcome> {
    const entry = deps.registry.get(chatId);
    if (entry === undefined) return { status: "refused", reason: "this chat is no longer live" };
    const fork = await entry.chat.forkSession(rowId);
    if (!fork.ok) return { status: "refused", reason: fork.reason };
    const { agentName, cwd } = entry;
    // Recorded before it is opened: a failed open leaves a session the user can still find.
    deps.history?.onSessionNew(agentName, cwd, fork.sessionId, open.label);
    return {
      status: "forked",
      open: await openSession({ agentName, cwd, sessionId: fork.sessionId, via: "load", ...open }),
      ...(fork.promptText !== undefined ? { promptText: fork.promptText } : {}),
    };
  }

  async function closeConversation(
    chatId: string,
  ): Promise<CloseConversationOutcome> {
    if (deps.registry.get(chatId) === undefined) {
      return { status: "unknown-chat" };
    }
    // Chat close revokes the flow synchronously — a late
    // authenticate/establishment settlement is inert from here on.
    deps.auth?.retire(chatId);
    // Registry close cancels any in-flight establishment (the reservation
    // key is released identity-safely on settle — a retry may reserve again).
    await deps.registry.close(chatId);
    return { status: "closed", chatId };
  }

  async function cancelItem(
    chatId: string,
    toolRowId: string,
  ): Promise<{ ok: true } | { ok: false; reason: string }> {
    const entry = deps.registry.get(chatId);
    if (entry === undefined) return { ok: false, reason: "unknown chat" };
    return entry.chat.cancelItem(toolRowId);
  }

  function renameChatFor(chatId: string, title: string, titles: ChatTitles): void {
    renameChat(chatId, title, titles, deps);
  }

  function pinChatFor(chatId: string, pinned: boolean): boolean {
    return pinChat(chatId, pinned, deps);
  }

  return {
    attach(p) {
      const id = ++attachmentSeq;
      attachment = { id, presentation: p };
      return () => {
        // identity-safe: only the CURRENT attachment is detached
        if (attachment?.id === id) attachment = undefined;
      };
    },
    attachmentState() {
      return attachment === undefined ? "detached" : "attached";
    },
    aggregateDeps,
    startConversation,
    openSession,
    submitPrompt: flow.submitPrompt,
    reconnect: reconnectGuarded,
    acceptSubmission: flow.acceptSubmission,
    cancelItem,
    forkConversation,
    renameChat: renameChatFor,
    pinChat: pinChatFor,
    acceptance: () => flow.acceptance(),
    isQueuedSubmission: flow.isQueuedSubmission,
    noteDraft: (chatId, viewId, text) => unsent?.noteDraft(chatId, viewId, text),
    claimDraft: (chatId, display) => unsent?.claimDraft(chatId, display),
    closeConversation,
  };
}
