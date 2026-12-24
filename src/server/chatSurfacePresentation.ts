// Q-10: the chat-surface presentation cluster out of attachView — presenting a
// live chat, installing a resumed one, and the meta tail both carry. The moved
// bodies are the pre-extraction text; only closure access became the destructured
// `ctx` below. The cluster owns no state of its own: everything it writes lives
// in the shared `ConnectionState` (`ctx.conn`) or the `deliveries` map.
// No module-scope mutable state.

import type { ProjectRuntime } from "./projectTypes.js";
import { createSnapshotDelivery, showChatFrame, type createChatViewPresenter } from "../presentation/chatViewPresenter.js";
import { projectChatCommands, projectChatOptions, projectQueuedPrompts, projectSessionMeta, sendNowFactsOf } from "../presentation/chatSemantics.js";
import type { SlashCommandView, SessionOptionsView } from "../domain/acpProjection.js";
import type { ChatHeaderView, HostMessage } from "../wire/protocol.js";
import type { ChatRegistryEntry } from "../chat/chatRegistry.js";
import type { StandaloneAuthDescription } from "./standaloneAuth.js";
import { clearResync } from "./confirmationState.js";
import type { ConnectionState, ChatOpMessage, OpDelivery } from "./connectionState.js";
import type { ChatApplication } from "../application/chatApplication.js";
import type { ConnectionAccess } from "./connectionAccess.js";

import type { Log } from "../util/log.js";
export type ChatSurfacePresentationCtx = {
  /** The facts this connection shares with its handler modules (N-2). */
  readonly conn: ConnectionState;
  readonly deliveries: Map<string, OpDelivery>;
  readonly presenter: ReturnType<typeof createChatViewPresenter>;
  readonly seenOpenInFlight: Set<string>;
  post(message: HostMessage): void;
  log: Log;
  bindProject(projectId: string): { resumed: boolean } | undefined;
  postMessagesSnapshot(): void;
  disposeChildDelivery(): void;
  ensureFactsSubscribed(runtime: ProjectRuntime, application: ChatApplication): void;
  ensureAuthSubscribed(runtime: ProjectRuntime): void;
  draftOfChat(chatId: string): { kind: "absent"; revision: number } | { kind: "present"; text: string; revision: number };
  headerOf(chatId: string): ChatHeaderView | null;
  cachedOptionsFor(runtime: ProjectRuntime | undefined, chatId: string): SessionOptionsView | undefined;
  cachedCommandsFor(runtime: ProjectRuntime | undefined, chatId: string): SlashCommandView[] | undefined;
  hiddenOptionsOf(runtime: ProjectRuntime | undefined, chatId: string): readonly string[] | undefined;
  favoritesFor(runtime: ProjectRuntime, entry: ChatRegistryEntry): Record<string, readonly string[]>;
  openInFlight(chatId: string): boolean;
  openLabelOf(chatId: string): string;
  postInteractions(chatId: string, childId?: string): readonly { kind: string; requestId?: unknown }[] | undefined;
  postAuthCard(chatId: string, description: StandaloneAuthDescription | undefined): void;
  publishRoots(): void;
  postFailedWork(chatId: string): void;
  postRecovery(chatId: string): void;
  postRestart(chatId: string): void;
  postAttachments(chatId: string): void;
  postTurnHealthNow(chatId: string): void;
} & Pick<ConnectionAccess, "clearPresentedFieldFailures" | "setSurface" | "viewportExtras" | "pendingRuntime">;

export function createChatSurfacePresentation(ctx: ChatSurfacePresentationCtx) {
  const {
    conn, deliveries, presenter, seenOpenInFlight, post, log, clearPresentedFieldFailures, bindProject,
    postMessagesSnapshot, disposeChildDelivery, ensureFactsSubscribed, ensureAuthSubscribed, setSurface,
    draftOfChat, viewportExtras, headerOf, cachedOptionsFor, cachedCommandsFor, hiddenOptionsOf, favoritesFor, openInFlight,
    openLabelOf, postInteractions, postAuthCard, publishRoots, pendingRuntime, postFailedWork, postRecovery,
    postRestart, postAttachments, postTurnHealthNow,
  } = ctx;

  /** Shared bind, subscription and fresh-delivery install for a presented or
   * resumed root. Live-only field-failure clearing stays with the caller. */
  function beginPresentation(runtime: ProjectRuntime, application: ChatApplication, chatId: string) {
    const wasBound = conn.boundProjectId !== undefined;
    bindProject(runtime.projectId);
    if (wasBound) postMessagesSnapshot();
    conn.receivesProjectBroadcasts = true;
    disposeChildDelivery();
    conn.displayedChild = undefined;
    ensureFactsSubscribed(runtime, application);
    ensureAuthSubscribed(runtime);
    if (conn.focusedChatId !== "" && conn.focusedChatId !== chatId) deliveries.delete(conn.focusedChatId);
    conn.view = "show-chat";
    conn.focusedChatId = chatId;
    conn.recoveryConfirmations = clearResync(conn.recoveryConfirmations);
    conn.viewContext.select({ kind: "chat", chatId });
    const surfaceTitle = conn.rootsPresentation?.titleOf(chatId);
    setSurface({ kind: "chat", chatId, ...(surfaceTitle !== undefined ? { title: surfaceTitle } : {}) });
    conn.seenChats.add(chatId);
    const delivery = createSnapshotDelivery<ChatOpMessage>(op => post(op), op => op.rev);
    deliveries.set(chatId, delivery);
    delivery.begin();
    return { delivery, facts: application.facts.chat(chatId) };
  }

  /** Present one existing live chat of this project to this
   * connection — fresh delivery, snapshot, turn replay and interaction gates. */
  function presentLiveChat(runtime: ProjectRuntime, application: ChatApplication, chatId: string, startId?: string): void {
    // A displaced closure never presents or re-subscribes; its
    // in-flight continuations must not touch the context its successor owns.
    if (conn.lease !== "active") return;
    // The connection's project binding is immovable. A presentation of
    // another project is refused; it never rebinds the socket.
    if (conn.boundProjectId !== undefined && conn.boundProjectId !== runtime.projectId) {
      log.warn("channel: presentation refused — the connection is bound to another project");
      return;
    }
    const previousChatId = conn.focusedChatId;
    clearPresentedFieldFailures(runtime.projectId, previousChatId);
    if (chatId !== previousChatId) clearPresentedFieldFailures(runtime.projectId, chatId);
    const { delivery, facts } = beginPresentation(runtime, application, chatId);
    // A switch restores this tab's retained draft verbatim;
    // the per-connection store is the only draft owner.
    application.service.claimDraft(chatId, conn.viewContext.displayStore);
    const retainedDraft = draftOfChat(chatId);
    const entry = application.registry.get(chatId);
    const chat = entry?.chat;
    post(showChatFrame({
      chatId,
      cwd: facts?.cwd ?? "",
      ...(startId !== undefined ? { startId } : {}),
      // The browser draws this connection's unread marker.
      showUnseenMarker: true,
      ...(retainedDraft.kind === "present" ? { draft: retainedDraft.text } : {}),
      ...viewportExtras(chatId),
      // The complete root capability set rides the same tail —
      // a reload reconstructs options/usage/title/commands without a second
      // session round-trip.
      usage: chat?.latestUsage() ?? null,
      bannerTitle: conn.rootsPresentation?.titleOf(chatId) ?? "",
      header: headerOf(chatId),
      autoApprove: chat?.autoApprove() ?? false,
      availableCommands: projectChatCommands(chat, cachedCommandsFor(runtime, chatId)),
      sessionOptions: projectChatOptions(chat, cachedOptionsFor(runtime, chatId), hiddenOptionsOf(runtime, chatId)),
      modelFavorites: entry === undefined ? {} : favoritesFor(runtime, entry),
      // The load overlay rides the view frame, so a reload during
      // the load reconstructs it from host facts.
      ...(openInFlight(chatId) ? { loadInProgress: true as const, loadLabel: openLabelOf(chatId) } : {}),
    }));
    // Remember that this connection's view says the overlay is up, so
    // the host-side settle can lift it even when the opener's socket is gone.
    if (openInFlight(chatId)) seenOpenInFlight.add(chatId);
    const snapshot = application.facts.snapshot(chatId);
    presenter.postSnapshot(
      delivery,
      m => post(m),
      () => {},
      chatId,
      { rev: snapshot?.rev ?? 0, items: snapshot?.items ?? [] },
      conn.rootsPresentation?.firstUnseen(chatId)?.itemId ?? null,
    );
    if (facts?.state) {
      const stateWord = headerOf(chatId)?.stateWord ?? null;
      presenter.replayTurn(chatId, facts.state, stateWord, () => {}, m => post(m));
    }
    postInteractions(chatId);
    // A full card replacement so a reload/tab join never shows stale
    // sign-in state.
    postAuthCard(chatId, runtime.auth()?.describe(chatId));
    postMetaTail(chatId);
    publishRoots();
  }

  /** Install the resumed root in the already-mounted chat.
   * Same bookkeeping as presentLiveChat, but the chat is not re-shown: the
   * snapshot (carrying the saved viewport) plus the meta tail and one
   * `tab/restore` frame replace it in place. */
  function presentResumedChat(runtime: ProjectRuntime, application: ChatApplication, chatId: string): void {
    if (conn.boundProjectId !== undefined && conn.boundProjectId !== runtime.projectId) {
      log.warn("channel: presentation refused — the connection is bound to another project");
      return;
    }
    const { delivery, facts } = beginPresentation(runtime, application, chatId);
    const snapshot = application.facts.snapshot(chatId);
    presenter.postSnapshot(
      delivery,
      m => post(m),
      () => {},
      chatId,
      { rev: snapshot?.rev ?? 0, items: snapshot?.items ?? [] },
      conn.rootsPresentation?.firstUnseen(chatId)?.itemId ?? null,
      undefined,
      viewportExtras(chatId),
    );
    if (facts?.state) {
      const stateWord = headerOf(chatId)?.stateWord ?? null;
      presenter.replayTurn(chatId, facts.state, stateWord, () => {}, m => post(m));
    }
    postInteractions(chatId);
    postAuthCard(chatId, runtime.auth()?.describe(chatId));
    postMetaTail(chatId);
    application.service.claimDraft(chatId, conn.viewContext.displayStore);
    // Only THIS context's viewContext is read — never another tab's.
    const draft = draftOfChat(chatId);
    post({
      t: "tab/restore",
      chatId,
      ...(draft.kind === "present" ? { draft: draft.text } : {}),
      draftRevision: draft.revision,
      ...viewportExtras(chatId),
    });
    publishRoots();
  }

  /** The meta frames every presentation tail carries, projected
   * from live facts (session options/commands/usage/title/header, favorites,
   * queue and turn health). Native panel producers are untouched. */
  function postMetaTail(chatId: string): void {
    const runtime = pendingRuntime();
    const application = runtime?.application();
    const entry = application?.registry.get(chatId);
    const chat = entry?.chat;
    if (application === undefined || chat === undefined) return;
    post(projectSessionMeta(
      chatId,
      chat,
      conn.rootsPresentation?.titleOf(chatId) ?? "",
      headerOf(chatId),
      cachedOptionsFor(runtime, chatId),
      cachedCommandsFor(runtime, chatId),
      hiddenOptionsOf(runtime, chatId),
    ));
    post({ t: "model-favorites", chatId, favorites: runtime === undefined || entry === undefined ? {} : favoritesFor(runtime, entry) });
    const queue = chat.queuedProjection();
    post(projectQueuedPrompts(chatId, queue, sendNowFactsOf(chat)));
    // Failed work rides the tail after the queue and before
    // turn health, without `live`/`inserted` — a snapshot rehydrates, never
    // announces and never writes a draft.
    postFailedWork(chatId);
    // The recovery/restart cards follow the same presentation tail.
    postRecovery(chatId);
    postRestart(chatId);
    // The chip strip is part of the presentation tail.
    postAttachments(chatId);
    postTurnHealthNow(chatId);
  }

  return { presentLiveChat, presentResumedChat, postMetaTail };
}
