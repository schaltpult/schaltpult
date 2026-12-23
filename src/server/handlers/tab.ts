// 8E3: the tab duplicate/clone and webview-ready handlers out of
// attachView. The moved bodies are the pre-extraction text; only closure
// access became `ctx.*`. The clone payload type, `cloneDraft` and the two
// pending-root-form helpers move with their only callers; connection
// lifecycle helpers (`bindProject`, `unbindProject`, `resumeSurface`,
// `postReceipts`) stay on the connection and are reached through ctx. No
// module-scope mutable state.

import type { DraftFact, DraftOwner } from "../../application/byteOwnership.js";
import type { ChatApplication } from "../../application/chatApplication.js";
import type { RetainedDraft } from "../../application/stoppedWork.js";
import type { PartialForm, ViewSelection, Viewport } from "../../application/viewContext.js";
import type { ChatAggregate } from "../../chat/chatTypes.js";
import type { SlashCommandView, SessionOptionsView } from "../../domain/acpProjection.js";
import { noticeFrame } from "../../messages/noticeFrames.js";
import type { createChatViewPresenter } from "../../presentation/chatViewPresenter.js";
import { projectChatCommands, projectChatOptions } from "../../presentation/chatSemantics.js";
import type { ChatHeaderView, HostMessage } from "../../wire/protocol.js";
import type { CloneTicketSource, CloneTickets } from "../cloneTickets.js";
import type { AuthorizedCommand } from "../authority/types.js";
import type { ProjectRuntimes } from "../projects.js";
import type { ProjectRuntime } from "../projectTypes.js";
import type { StandaloneAuthDescription } from "../standaloneAuth.js";
import type { ConsentPending } from "./launchConsent.js";
import type { ConnectionState } from "../connectionState.js";
import type { ConnectionAccess } from "../connectionAccess.js";


/** Exactly the recoverable per-tab facts a clone copies — no
 * retained work, no unread state, no lease, no credentials. */
import type { Log } from "../../util/log.js";
export type ClonePayload = {
  selection: ViewSelection;
  viewport: Viewport;
  draft: { kind: "absent" } | { kind: "present"; text: string };
  partialForms: readonly Extract<PartialForm, { kind: "present" }>[];
  /** Display facts only — the clone mints its own ids. */
  attachments: readonly DraftFact[];
  /** The source tab context token, so the clone can ask the store for
   * the source's entries. A host fact; never a client-supplied value. */
  sourceContextToken?: string;
};

export const TAB_COMMANDS = [
  "tab/duplicate",
  "tab/clone",
  "tab/release",
  "webview/ready",
] as const;

export type TabCommand = (typeof TAB_COMMANDS)[number];
type TabAuthorized = Extract<AuthorizedCommand, { command: TabCommand }>;

/** The connection facts this family reads. The reassigned connection facts are the shared
 * `state` record (N-2), so a read is always the live value. */
export type TabHandlersCtx = {
  readonly deps: {
    readonly projects: ProjectRuntimes;
  };
  readonly cloneTickets: CloneTickets<ClonePayload>;
  readonly tabId: string;
  readonly presenter: ReturnType<typeof createChatViewPresenter>;
  readonly send: (message: unknown) => void;
  readonly post: (message: HostMessage) => void;
  readonly log: Log;
  readonly state: Pick<ConnectionState, "lease" | "view" | "focusedChatId" | "viewContext" | "context" | "boundProjectId" | "pendingResumeToken" | "receivesProjectBroadcasts" | "displayedChild" | "rootsPresentation">;
  bindProject(projectId: string): { resumed: boolean } | undefined;
  unbindProject(): void;
  holdsNoProjectState(): boolean;
  postWelcome(): void;
  presentLiveChat(runtime: ProjectRuntime, application: ChatApplication, chatId: string): void;
  presentChild(
    runtime: ProjectRuntime,
    application: ChatApplication,
    chatId: string,
    childId: string,
    recovery?: "auto" | "defer",
    restored?: boolean,
  ): void;
  draftOfChat(chatId: string): RetainedDraft;
  consentPending(): ConsentPending | undefined;
  consentMessage(runtime: ProjectRuntime, pending: ConsentPending): HostMessage & { t: "view"; view: "consent" };
  postReceipts(): void;
  resumeSurface(runtime: ProjectRuntime, application: ChatApplication | undefined, mountedChatId: string | undefined): void;
  /** Show a child of the chat just presented, or say that it is gone. */
  restoreChild(runtime: ProjectRuntime, application: ChatApplication, chatId: string, childId: string): void;
  /** End this connection now: what it owned is free before the socket closes. */
  release(): void;
  headerOf(chatId: string): ChatHeaderView | null;
  cachedOptionsFor(runtime: ProjectRuntime | undefined, chatId: string): SessionOptionsView | undefined;
  cachedCommandsFor(runtime: ProjectRuntime | undefined, chatId: string): SlashCommandView[] | undefined;
  hiddenOptionsOf(runtime: ProjectRuntime | undefined, chatId: string): readonly string[] | undefined;
  postInteractions(chatId: string, childId?: string): void;
  postAuthCard(chatId: string, description: StandaloneAuthDescription | undefined): void;
} & Pick<ConnectionAccess, "setSurface" | "viewportExtras">;

export type TabHandlers = {
  /** `envelope` is read by webview/ready (resume/restore/mounted hints). */
  handle(authorized: TabAuthorized, envelope: Record<string, unknown>): void;
};

export function createTabHandlers(ctx: TabHandlersCtx): TabHandlers {
  /** The composer text without its private revision — the
   * clone's own store assigns a new revision when it applies the draft. */
  function cloneDraft(chatId: string): ClonePayload["draft"] {
    const draft = ctx.draftOfChat(chatId);
    return draft.kind === "present" ? { kind: "present", text: draft.text } : { kind: "absent" };
  }

  function pendingRootFormIds(chat: ChatAggregate | undefined): Set<string> {
    return new Set(
      chat?.pendingInteractions()
        .filter(card => card.kind === "elicitation" && card.child === undefined && card.mode === "form")
        .map(card => card.interactionId) ?? [],
    );
  }

  /** Only values whose root form card is still pending. */
  function pendingRootForms(runtime: ProjectRuntime | undefined, chatId: string): readonly Extract<PartialForm, { kind: "present" }>[] {
    const pending = pendingRootFormIds(runtime?.application()?.registry.get(chatId)?.chat);
    return ctx.state.viewContext.partialFormsOf(chatId).filter(form => pending.has(form.interactionId));
  }

  /** `webview/ready`: bind the selected project, then resume, restore or re-present the tab's surface. */
  function handleWebviewReady(authorized: Extract<TabAuthorized, { command: "webview/ready" }>, envelope: Record<string, unknown>): void {
    // Readiness for the selected project binds this
    // connection, so a tab that never launched a chat still receives the
    // project's shared facts and its other-tab notices. A connection that
    // presents nothing may follow its selection to another project; one
    // that holds a conversation keeps its binding.
    const wantedProject = authorized.target.projectId;
    let resolution: { resumed: boolean } | undefined;
    if (wantedProject !== null) {
      if (ctx.state.boundProjectId !== undefined && ctx.state.boundProjectId !== wantedProject) {
        if (!ctx.holdsNoProjectState()) {
          ctx.log.warn("channel: webview/ready refused — this connection already holds another project's conversation");
          return;
        }
        ctx.unbindProject();
      }
      // Only this handshake may present a stored token.
      ctx.state.pendingResumeToken = typeof envelope.resumeToken === "string" ? envelope.resumeToken : undefined;
      try {
        resolution = ctx.bindProject(wantedProject);
      } finally {
        ctx.state.pendingResumeToken = undefined;
      }
    }
    const openChatId = typeof envelope.openChatId === "string" ? envelope.openChatId : undefined;
    if (openChatId === undefined) return presentAfterBind(authorized, envelope, resolution);
    // The chat the user chose comes instead of the one this tab showed last:
    // showing that one first could mark it read.
    const runtime = ctx.state.boundProjectId === wantedProject && wantedProject !== null ? ctx.deps.projects.get(wantedProject) : undefined;
    const application = runtime?.application();
    if (runtime !== undefined && application?.registry.get(openChatId) !== undefined) {
      ctx.presentLiveChat(runtime, application, openChatId);
      if (typeof envelope.openChildId === "string") ctx.restoreChild(runtime, application, openChatId, envelope.openChildId);
      if (resolution?.resumed === true) ctx.postReceipts();
      return;
    }
    presentAfterBind(authorized, envelope, resolution);
    ctx.post(noticeFrame("restore.origin-gone"));
  }

  /** What a connection shows that names no chat to open. */
  function presentAfterBind(
    authorized: Extract<TabAuthorized, { command: "webview/ready" }>,
    envelope: Record<string, unknown>,
    resolution: { resumed: boolean } | undefined,
  ): void {
    // A resumed context presents its own live selection first
    // (the refresh path). A selection that is no longer live presents no
    // other root — the ended surface belongs to a later plan.
    const tabContext = ctx.state.context;
    if (resolution?.resumed === true && tabContext !== undefined) {
      const runtime = ctx.deps.projects.get(tabContext.projectId);
      if (runtime !== undefined) {
        // A resumed tab always returns to its recorded
        // surface — never to the project's latest chat. A consent/launcher
        // surface needs no activated application.
        ctx.resumeSurface(runtime, runtime.application(), typeof envelope.mountedChatId === "string" ? envelope.mountedChatId : undefined);
        // One receipts push for this context, AFTER the
        // resume tail — every unacknowledged receipt across chats plus the
        // rejected rows (both empty when nothing is outstanding).
        ctx.postReceipts();
        return;
      }
    }
    // Refresh reconnection — a tab may re-present its last live
    // chat by id; authority revalidates the chat against the runtime
    // before any snapshot is replayed (a stale/foreign id is a no-op).
    const restoreChatId = typeof envelope.restoreChatId === "string" && envelope.restoreChatId.length > 0 ? envelope.restoreChatId : undefined;
    if (restoreChatId !== undefined) {
      const runtime = authorized.target.projectId !== null ? ctx.deps.projects.get(authorized.target.projectId) : undefined;
      const application = runtime?.application();
      // A restore may only present the bound project. A mismatch is
      // a refusal, never a rebind.
      if (runtime !== undefined && ctx.state.boundProjectId !== undefined && ctx.state.boundProjectId !== runtime.projectId) {
        ctx.log.warn("channel: webview/ready restore refused — the connection is bound to another project");
        return;
      }
      if (application && application.registry.get(restoreChatId) !== undefined) {
        // A FRESH delivery per presentation: a repeated restore (or a
        // re-ready) must never finish an already-finished delivery.
        ctx.presentLiveChat(runtime!, application, restoreChatId);
        return;
      }
      ctx.log.warn("channel: webview/ready restore refused for unknown chat");
      ctx.post(noticeFrame("chat.previous-not-live"));
    }
    // A reload handshake restores the surface the tab left — a
    // token-only reload whose context resolved fresh (evicted, unknown,
    // duplicate) must not auto-present the project's latest live chat.
    if (envelope.reloadRestore === true && restoreChatId === undefined && resolution?.resumed !== true) {
      ctx.state.view = "welcome";
      ctx.state.focusedChatId = "";
      ctx.state.viewContext.select({ kind: "launcher" });
      ctx.setSurface({ kind: "launcher" });
      ctx.postWelcome();
      return;
    }
    // A fresh view of an already-selected project re-presents the
    // runtime's current live chat — pending root requests stay reachable
    // from any connected view of the project.
    if (restoreChatId === undefined && resolution?.resumed !== true && authorized.target.projectId !== null && ctx.state.view !== "consent") {
      const runtime = ctx.deps.projects.get(authorized.target.projectId);
      const application = runtime?.application();
      // A re-ready on a connection that already displays a
      // child keeps that child. Presenting the focused root here would
      // silently replace the restored child scope with the root.
      const displayed = ctx.state.displayedChild;
      if (runtime !== undefined && application !== undefined && ctx.state.view === "show-child" && displayed !== undefined) {
        ctx.presentChild(runtime, application, displayed.chatId, displayed.childId, "defer", true);
        return;
      }
      // A re-ready on the same connection keeps its
      // selected root. Only a connection that has presented nothing picks
      // the runtime's latest chat. Presenting latest here would let a
      // chat-mount remount bounce an explicit switch.
      const focused = ctx.state.focusedChatId !== "" ? application?.registry.get(ctx.state.focusedChatId) : undefined;
      const target = focused ?? (application?.registry.all() ?? []).at(-1);
      if (runtime && application && target) {
        // A FRESH delivery per presentation: a re-ready (e.g. the mount
        // ping of a second view) must never finish an already-finished one.
        ctx.presentLiveChat(runtime, application, target.chatId);
        return;
      }
    }
    const reReadyConsent = ctx.state.view === "consent" ? ctx.consentPending() : undefined;
    const reReadyProjectId = ctx.state.boundProjectId;
    const reReadyRuntime = reReadyProjectId !== undefined ? ctx.deps.projects.get(reReadyProjectId) : undefined;
    if (reReadyConsent !== undefined && reReadyRuntime !== undefined) ctx.send(ctx.consentMessage(reReadyRuntime, reReadyConsent));
    else if (ctx.state.view === "show-chat" && ctx.state.focusedChatId !== "") {
      const focusedProjectId = ctx.state.boundProjectId;
      const runtime = focusedProjectId !== undefined ? ctx.deps.projects.get(focusedProjectId) : undefined;
      const application = runtime?.application();
      const facts = application?.facts.chat(ctx.state.focusedChatId);
      if (application && facts) {
        const retained = ctx.draftOfChat(ctx.state.focusedChatId);
        const focusedChat = application.registry.get(ctx.state.focusedChatId)?.chat;
        ctx.send({
          t: "view",
          view: "show-chat",
          chatId: ctx.state.focusedChatId,
          cwd: facts.cwd,
          showUnseenMarker: true,
          // A re-present restores the retained draft
          // it omitted before.
          ...(retained.kind === "present" ? { draft: retained.text } : {}),
          ...ctx.viewportExtras(ctx.state.focusedChatId),
          sessionOptions: projectChatOptions(
            focusedChat,
            ctx.cachedOptionsFor(runtime, ctx.state.focusedChatId),
            ctx.hiddenOptionsOf(runtime, ctx.state.focusedChatId),
          ),
          availableCommands: projectChatCommands(focusedChat, ctx.cachedCommandsFor(runtime, ctx.state.focusedChatId)),
        });
        const snapshot = application.facts.snapshot(ctx.state.focusedChatId);
        ctx.send({
          t: "snapshot",
          chatId: ctx.state.focusedChatId,
          rev: snapshot?.rev ?? 0,
          items: snapshot?.items ?? [],
          firstUnseenItemId: ctx.state.rootsPresentation?.firstUnseen(ctx.state.focusedChatId)?.itemId ?? null,
        });
        if (facts.state) {
          const stateWord = ctx.headerOf(ctx.state.focusedChatId)?.stateWord ?? null;
          ctx.presenter.replayTurn(ctx.state.focusedChatId, facts.state, stateWord, () => {}, m => ctx.send(m));
        }
        // The same per-connection partial-form push as every
        // other interactions seam.
        ctx.postInteractions(ctx.state.focusedChatId);
        // Reload/focus re-projects the shared sign-in state.
        ctx.postAuthCard(ctx.state.focusedChatId, runtime?.auth()?.describe(ctx.state.focusedChatId));
      }
    }
    return;
  }

  function handle(authorized: TabAuthorized, envelope: Record<string, unknown>): void {
    switch (authorized.command) {
      case "tab/duplicate": {
        // Capture this connection's own context once and mint
        // one one-use ticket. Nothing is submitted, spawned or copied from the
        // project; the source's own frames are unchanged.
        const projectId = authorized.target.projectId;
        const runtime = ctx.deps.projects.get(projectId);
        const selection = { ...ctx.state.viewContext.selection() };
        const selectedChatId = selection.kind === "chat" ? selection.chatId : undefined;
        const tabContext = ctx.state.context;
        const payload: ClonePayload = {
          selection,
          viewport: selectedChatId === undefined ? { kind: "absent" } : ctx.state.viewContext.viewportOf(selectedChatId),
          draft: selectedChatId === undefined ? { kind: "absent" } : cloneDraft(selectedChatId),
          partialForms: selectedChatId === undefined ? [] : pendingRootForms(runtime, selectedChatId),
          // The chips' display facts and the source context
          // token — bytes stay in the host store and never ride the ticket.
          attachments: selectedChatId === undefined || tabContext === undefined || runtime === undefined
            ? []
            : runtime.bytes().describeDrafts({ kind: "draft", tabId: tabContext.token, chatId: selectedChatId }),
          ...(selectedChatId === undefined || tabContext === undefined
            ? {}
            : { sourceContextToken: tabContext.token }),
        };
        const source: CloneTicketSource = {
          tabId: ctx.tabId,
          notify: event => {
            // Only this source socket is told, and only while it is connected.
            if (ctx.state.lease !== "active") return;
            if (event === "cloned") ctx.send({ t: "tab/clone-result", outcome: "cloned" });
            else if (event === "failed") ctx.send({ t: "tab/clone-result", outcome: "failed" });
            else ctx.send({ t: "tab/clone-expired" });
          },
        };
        try {
          const minted = ctx.cloneTickets.mint(source, projectId, payload);
          ctx.send({ t: "tab/clone-ticket", ticket: minted.ticket, expiresAt: minted.expiresAt });
        } catch (error) {
          ctx.log.error(`channel: clone ticket mint failed (${error instanceof Error ? error.message : String(error)})`);
          ctx.send({ t: "tab/clone-result", outcome: "failed", reason: "mint-failed" });
        }
        return;
      }
      case "tab/release": {
        ctx.release();
        return;
      }
      case "tab/clone": {
        // Validate → delete → apply, all synchronous: the
        // ticket is gone before any state is touched, so a replay is `used`.
        const outcome = ctx.cloneTickets.consume(authorized.target.ticket, { boundProjectId: ctx.state.boundProjectId });
        if (!outcome.ok) {
          ctx.log.warn(`channel: clone ticket refused: ${outcome.reason}`);
          ctx.send({ t: "tab/clone-refused", reason: outcome.reason });
          return;
        }
        const runtime = ctx.deps.projects.get(outcome.projectId);
        if (runtime === undefined) {
          ctx.log.warn("channel: clone ticket refused: foreign");
          // The source already lost its ticket; tell it the truth
          // instead of leaving its Duplicate action waiting.
          outcome.notify("failed");
          ctx.send({ t: "tab/clone-refused", reason: "foreign" });
          return;
        }
        // The client writes the resume token only once it has
        // adopted this project, so `tab/cloned` precedes the bind that sends
        // `tab/resume`. Otherwise a clone's first reload loses its context.
        ctx.send({ t: "tab/cloned", projectId: runtime.projectId, canonicalDir: runtime.canonicalDir });
        ctx.bindProject(runtime.projectId);
        ctx.state.receivesProjectBroadcasts = true;
        const payload = outcome.payload;
        const application = runtime.application();
        const target = payload.selection.kind === "chat" ? payload.selection : undefined;
        if (target !== undefined && application !== undefined && application.registry.get(target.chatId) !== undefined) {
          // The chat is still live: apply the copied facts to THIS connection's
          // distinct tabId/ViewContext, then present it (presentation only).
          ctx.state.viewContext.select({ kind: "chat", chatId: target.chatId });
          ctx.state.viewContext.setDraft(payload.draft);
          ctx.state.viewContext.setViewportOf(target.chatId, payload.viewport);
          const pending = pendingRootFormIds(application.registry.get(target.chatId)!.chat);
          for (const form of payload.partialForms) {
            if (pending.has(form.interactionId)) ctx.state.viewContext.setPartialForm(form);
          }
          // Every copied chip is a fresh id owned by THIS
          // connection's draft owner; the source's entries are only read.
          const tabContext = ctx.state.context;
          if (payload.sourceContextToken !== undefined && payload.attachments.length > 0 && tabContext !== undefined) {
            const destination: DraftOwner = { kind: "draft", tabId: tabContext.token, chatId: target.chatId };
            const source: DraftOwner = { kind: "draft", tabId: payload.sourceContextToken, chatId: target.chatId };
            for (const fact of payload.attachments) {
              runtime.bytes().cloneDraft(source, fact.sourceId, destination, fact);
            }
          }
          ctx.presentLiveChat(runtime, application, target.chatId);
          // Only now is the clone really applied.
          outcome.notify("cloned");
          return;
        }
        // The chat retired between mint and consume — the clone binds
        // the project and shows the launcher; nothing else is copied.
        ctx.state.view = "welcome";
        ctx.state.focusedChatId = "";
        ctx.state.viewContext.select({ kind: "launcher" });
        ctx.postWelcome();
        outcome.notify("cloned");
        return;
      }
      case "webview/ready":
        handleWebviewReady(authorized, envelope);
        return;
    }
  }
  return { handle };
}
