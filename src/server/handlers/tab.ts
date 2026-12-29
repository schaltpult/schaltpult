// 8E3: the tab duplicate/clone and webview-ready handlers out of
// attachView. The moved bodies are the pre-extraction text; only closure
// access became `ctx.*`. The clone payload type, `cloneDraft` and the two
// pending-root-form helpers move with their only callers; connection
// lifecycle helpers (`bindProject`, `unbindProject`, `resumeSurface`,
// `postReceipts`) stay on the connection and are reached through ctx. No
// module-scope mutable state.

import type { DraftFact, DraftOwner } from "../../application/byteOwnership.js";
import type { PartialForm, ViewSelection, Viewport } from "../../application/viewContext.js";
import type { ChatAggregate } from "../../chat/chatTypes.js";
import { noticeFrame } from "../../messages/noticeFrames.js";
import type { CloneTicketSource, CloneTickets } from "../cloneTickets.js";
import type { AuthorizedOf } from "../authority/types.js";
import type { ProjectRuntime } from "../projectTypes.js";
import type { ViewChannelDeps, ViewPort } from "../channelDeps.js";
import {
  planWebviewReady,
  planWebviewReadyBind,
  readyRegistryOf,
  type ReadyAction,
} from "../webviewReadyPlan.js";


/** Exactly the recoverable per-tab facts a clone copies — no
 * retained work, no unread state, no lease, no credentials. */
import { errorMessage } from "../../util/errorMessage.js";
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

type TabCommand = (typeof TAB_COMMANDS)[number];
type TabAuthorized = AuthorizedOf<TabCommand>;

/** The connection facts this family reads. The reassigned connection facts are the shared
 * `state` record (N-2), so a read is always the live value. */
export type TabHandlersCtx = {
  readonly deps: Pick<ViewChannelDeps, "projects">;
  readonly cloneTickets: CloneTickets<ClonePayload>;
  readonly state: Pick<
    ViewPort["state"],
    | "lease" | "view" | "focusedChatId" | "viewContext" | "context" | "boundProjectId"
    | "pendingResumeToken" | "receivesProjectBroadcasts" | "displayedChild" | "rootsPresentation"
  >;
  /** End this connection now: what it owned is free before the socket closes. */
  release(): void;
} & Pick<
  ViewPort,
  | "tabId" | "send" | "post" | "log" | "bindProject" | "unbindProject"
  | "holdsNoProjectState" | "postWelcome" | "presentLiveChat" | "presentChild"
  | "draftOfChat" | "consentPending" | "consentMessage" | "postReceipts"
  | "resumeSurface" | "restoreChild" | "show"
>;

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

  /** The effect interpreter of the pure `webview/ready` plan. */
  function applyReadyAction(action: ReadyAction): void {
    switch (action.kind) {
      case "logWarn":
        ctx.log.warn(action.message);
        return;
      case "presentChat": {
        const runtime = ctx.deps.projects.get(action.projectId);
        const application = runtime?.application();
        if (runtime !== undefined && application !== undefined) ctx.presentLiveChat(runtime, application, action.chatId);
        return;
      }
      case "restoreChild": {
        const runtime = ctx.deps.projects.get(action.projectId);
        const application = runtime?.application();
        if (runtime !== undefined && application !== undefined) {
          ctx.restoreChild(runtime, application, action.chatId, action.childId);
        }
        return;
      }
      case "presentChild": {
        const runtime = ctx.deps.projects.get(action.projectId);
        const application = runtime?.application();
        if (runtime !== undefined && application !== undefined) {
          ctx.presentChild(runtime, application, action.chatId, action.childId, "defer", true);
        }
        return;
      }
      case "restoreSurface": {
        const runtime = ctx.deps.projects.get(action.projectId);
        if (runtime !== undefined) ctx.resumeSurface(runtime, runtime.application(), action.mountedChatId);
        return;
      }
      case "showLauncher":
        ctx.show({ kind: "launcher" });
        return;
      case "postWelcome":
        ctx.postWelcome();
        return;
      case "sendConsent": {
        const runtime = ctx.deps.projects.get(action.projectId);
        if (runtime !== undefined) ctx.send(ctx.consentMessage(runtime, action.pending));
        return;
      }
      case "postReceipts":
        ctx.postReceipts();
        return;
      case "postNotice":
        ctx.post(noticeFrame(action.notice));
        return;
    }
  }

  /** `webview/ready`: bind the selected project, then run the pure plan's surface effects. */
  function handleWebviewReady(authorized: Extract<TabAuthorized, { command: "webview/ready" }>, envelope: Record<string, unknown>): void {
    // Readiness for the selected project binds this
    // connection, so a tab that never launched a chat still receives the
    // project's shared facts and its other-tab notices. A connection that
    // presents nothing may follow its selection to another project; one
    // that holds a conversation keeps its binding.
    const wantedProject = authorized.target.projectId;
    const bind = planWebviewReadyBind(wantedProject, envelope, {
      boundProjectId: ctx.state.boundProjectId,
      holdsNoProjectState: ctx.holdsNoProjectState(),
    });
    if (bind.kind === "refuse") {
      ctx.log.warn(bind.warn);
      return;
    }
    let resolution: { resumed: boolean } | undefined;
    if (bind.kind === "bind") {
      if (bind.unbind) ctx.unbindProject();
      // Only this handshake may present a stored token.
      ctx.state.pendingResumeToken = bind.resumeToken;
      try {
        resolution = ctx.bindProject(bind.projectId);
      } finally {
        ctx.state.pendingResumeToken = undefined;
      }
    }
    const view = ctx.state.view;
    const actions = planWebviewReady(authorized, envelope, {
      boundProjectId: ctx.state.boundProjectId,
      resolution,
      view,
      focusedChatId: ctx.state.focusedChatId,
      displayedChild: ctx.state.displayedChild,
      tabContextProjectId: ctx.state.context?.projectId,
      consent: view === "consent" ? ctx.consentPending() : undefined,
    }, readyRegistryOf(ctx.deps.projects));
    for (const action of actions) applyReadyAction(action);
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
          ctx.log.error(`channel: clone ticket mint failed (${errorMessage(error)})`);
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
        ctx.show({ kind: "launcher" });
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
