// 8G5: the full chat transcript shell out of chatMount.ts. The moved
// body is the pre-split text; the mount-scope state it reads and writes is the
// shared `ctx.viewState` record (N-2).

import type { EmitCommand } from "../wire/clientCommands.js";
import { chatMenuActions, openReview } from "./chatActions.js";
import { createPromptSearchPanel } from "./promptSearchPanel.js";
import { createOwnPromptsPanel } from "./ownPromptsPanel.js";
import { createSavedPromptsPanel } from "./savedPromptsPanel.js";
import { createContextNoticeBar } from "./contextNoticeBar.js";
import { createQuoteButton } from "./quoteButton.js";
import { quoted } from "../presentation/messageParts.js";
import type { ChatMemory } from "../presentation/chatMemory.js";
import type { ChatHeaderView, UsageView } from "../wire/protocol.js";
import type { SessionOptionsLite } from "./statusBar.js";
import { createTimelineView } from "./timelineView.js";
import { createQuestionTimeline } from "./questionTimeline.js";
import type { InteractionCapabilities } from "./capabilities.js";
import { createInteractionForms } from "./interactionForms.js";
import { createJumpToLatest } from "./jumpToLatest.js";
import { createAnchorReporter } from "./anchorReporter.js";
import { resetForChatShell, timelineAnchorRead, type ChatViewState } from "./chatViewState.js";
import type { ChatVisibility, VisibilityKey } from "./chatVisibility.js";
import type { ViewPreferences } from "./viewPreferences.js";
import type { createChildStrip } from "./childStrip.js";
import type { SlashCommandLite } from "../presentation/slashCommands.js";
import { buildVisibilityControls, buildVisibilityGroups, type VisibilityModeSelect } from "./bannerControls.js";
import { createComposer } from "./composer.js";
import { createOptionsView } from "./optionsView.js";
import { syncScrollbarWidth } from "./scrollbarWidth.js";
import { chatSeedOf, noteCrashRow } from "../client/chatModel.js";
import { h } from "./dom.js";
import { basename } from "../util/format.js";
import { messageText } from "../messages/catalog.js";
import type { FieldRef } from "../messages/model.js";
import type { ChatHeaderHandle } from "./chatHeader.js";
import { disposeJumpToLatest, mountFindBar, mountReviewPanel, tearDownChatView } from "./chatSurface.js";

/** Mount-scope state and services the chat shell closes over. The per-chat
 * state is the one `ChatViewState` record `mountChatView` also reads and
 * writes (shared by reference with the child shell); the rest are
 * services. */
export type ChatShellCtx = {
  viewState: ChatViewState;
  capabilities: InteractionCapabilities;
  readonly memory: ChatMemory;
  chatVisibility: ChatVisibility;
  viewPrefs: ViewPreferences;
  childStrip: ReturnType<typeof createChildStrip>;
  byId(id: string): HTMLElement | null;
  readonly emit: EmitCommand;
  disposeComposer(): void;
  header: ChatHeaderHandle;
  formsUpdate(): void;
  renderLoadOverlay(): void;
  renderStatusBarDom(): HTMLElement;
  applyOptimisticPick(configId: string, value: string): boolean;
  emitFavoriteIntent(configId: string, value: string, favorite: boolean): void;
  closeOptionsPanel(): void;
  mountOptionsPanel(): void;
  /** The message bar's marker for a picker field (4B). */
  markerFor(field: FieldRef): HTMLElement | null;
  findIdOr(id: string): HTMLElement | undefined;
  composerUpdate(): void;
  chatConnectionLive(): boolean;
  updateContextNotice(): void;
  persistComposerHeight(px: number): void;
};

export type ChatShellMeta = {
  autoApprove?: boolean;
  availableCommands?: SlashCommandLite[] | null;
  sessionOptions?: SessionOptionsLite | null;
  loadInProgress?: boolean;
  loadLabel?: string | null;
  header?: ChatHeaderView | null;
};

export type ChatShell = {
  mount(
    chatId: string,
    cwd: string | null,
    draft?: string | null,
    bannerTitle?: string | null,
    usage?: UsageView | null,
    meta?: ChatShellMeta,
    mountJumpToLatest?: boolean,
  ): void;
};

export function createChatShell(ctx: ChatShellCtx): ChatShell {
function chatShell(
  chatId: string,
  cwd: string | null,
  draft?: string | null,
  bannerTitle?: string | null,
  usage?: UsageView | null,
  meta?: ChatShellMeta,
  /** Only a conversation transcript may host the return control —
   * the consent view reuses this shell over a non-transcript `[data-role='timeline']`. */
  mountJumpToLatest = true,
): void {
  const app = ctx.byId("app")!;
  // A kept same-chat options view still has its panel in the old shell DOM.
  ctx.viewState.session.optionsView?.close();
  // A same-chat re-presentation rebuilds the composer, and its draft may
  // predate what the user has typed since. Captured before the DOM goes.
  const composer = ctx.viewState.compose.handle;
  const carried = composer !== null && composer.chatId === chatId ? composer.carryOver() : null;
  app.textContent = "";
  tearDownChatView(ctx.viewState, ctx.childStrip, () => ctx.header.disposeChildRecovery()); // Mounted component state dies with the view
  // Line 1, the composer hint and every live header patch share the shared
  // header projection's title; bannerTitle is only the headerless fallback.
  const header = meta?.header ?? null;
  const seed = chatSeedOf({ ...meta, bannerTitle: bannerTitle ?? "", usage: usage ?? null });
  const displayTitle = seed.bannerText;
  resetForChatShell(ctx.viewState, chatId, seed);

  if (cwd !== null) {
    // The two-line self-identifying header — line 1 is the
    // conversation title, line 2 the agent · directory label · current state
    // from the shared projection (identical to the overview cards).
    const banner = h("div", "banner");
    const line1 = h("div", "banner-title");
    line1.dataset.role = "banner-title";
    // Line 1 is title left / visibility toggles right. The
    // full title still survives the ellipsis on the span's title attribute.
    const titleText = h("span", "banner-title-text");
    titleText.dataset.role = "banner-title-text";
    titleText.textContent = displayTitle;
    titleText.title = displayTitle;
    line1.appendChild(titleText);
    // The shared visibility builder — root keys scope "root". The browser
    // shell owns the slider toggle and re-parents the groups into its View menu.
    const key = (): VisibilityKey => ({ chatId: ctx.viewState.session.currentChatId, scope: "root" });
    const onSelect: VisibilityModeSelect = (kind, mode) => ctx.emit("ui/display-mode", { kind, mode });
    const onFork = (): void => ctx.emit("chat/fork", { chatId });
    const actions = chatMenuActions(ctx, chatId);
    const accountActions = {
      signIn: (): void => ctx.emit("chat/auth-sign-in", { chatId }),
      signOut: (): void => ctx.emit("chat/auth-sign-out", { chatId }),
    };
    const controls = ctx.capabilities.externalViewMenu === true
      ? buildVisibilityGroups(key, ctx.chatVisibility, onSelect, onFork, accountActions, actions)
      : buildVisibilityControls(key, ctx.chatVisibility, onSelect, onFork, accountActions, actions);
    ctx.viewState.handles.visibilityControls = controls;
    controls.setForkOffered(header?.forkOffered === true);
    controls.setAccount(header?.account ?? null);
    controls.span.dataset.role = "banner-controls";
    line1.appendChild(controls.span);
    const line2 = h("div", "banner-sub");
    line2.dataset.role = "banner-sub";
    const agent = h("span", "agent");
    agent.dataset.role = "banner-agent";
    agent.textContent = header?.agent ?? "";
    agent.title = header?.agent ?? "";
    const sep1 = h("span", "sep");
    sep1.setAttribute("aria-hidden", "true");
    sep1.textContent = "·";
    const dir = h("span", "dir");
    dir.dataset.role = "banner-dir";
    dir.textContent = header?.directoryLabel ?? basename(cwd);
    // Long paths never displace state — the full directory survives
    // the ellipsis on the accessible title.
    dir.title = header?.directory ?? cwd;
    dir.setAttribute("aria-label", header?.directory ?? cwd);
    const sep2 = h("span", "sep");
    sep2.setAttribute("aria-hidden", "true");
    sep2.textContent = "·";
    const stateWord = header?.stateWord ?? "";
    const state = h("span", ctx.header.stateSpanClass(stateWord));
    state.dataset.role = "banner-state";
    state.textContent = stateWord;
    state.title = stateWord;
    line2.append(agent, sep1, dir, sep2, state);
    banner.append(line1, line2);
    app.appendChild(banner); // Cwd visible before first send
    // v1 keeps exactly three parts; the v2 indicator is additive only when the
    // host actually reported background work. This also feeds the status bar.
    ctx.header.applyBackground(header?.backgroundText, header?.backgroundItems);
    // New conversation lives in the overview view title + the
    // unified launcher + the palette command — never in the Chat view.
  }
  if (ctx.viewState.session.optionsPanelOpen) ctx.mountOptionsPanel(); // panel overlay replaces the timeline surface while open

  // 06.1 BRIEF step 1: [data-role='timeline'] is the sole vertically scrolling middle
  // region (min-height: 0 in the flex column); everything below it anchors
  // to the panel bottom inside the single [data-role='bottom'] wrapper.
  const middle = h("div", "middle");
  const timeline = h("div");
  timeline.dataset.role = "timeline";
  // A labeled conversation region — no tablist/tab/tabpanel
  // semantics remain anywhere in the Chat view.
  timeline.setAttribute("role", "region");
  timeline.setAttribute("aria-label", "Conversation");
  middle.appendChild(timeline);
  app.appendChild(middle);
  // The timeline view owns keyed rows, the scroll burst and
  // the empty state for this chat's sole conversation scroll region.
  ctx.viewState.interactions.questionTimeline = createQuestionTimeline(timeline);
  ctx.viewState.handles.timelineView = createTimelineView(timeline, {
    chatId: () => ctx.viewState.session.currentChatId,
    scope: () => "root",
    prefs: ctx.viewPrefs,
    hostConfirmedCopy: ctx.capabilities.hostConfirmedCopy,
    hostDiffReview: ctx.capabilities.hostDiffReview,
    // A consent view (cwd null) has no session guidance.
    ...(cwd !== null ? { sessionState: () => ({ agentName: ctx.viewState.session.sessionAgentName, ready: ctx.viewState.session.sessionReady }) } : {}),
    copyText: ctx.capabilities.copyText, // 3d.7: code-block chrome
    visibility: ctx.chatVisibility, // Banner mode drives thought-row re-resolve
    emit: ctx.emit,
    onCrashSeen: () => {
      noteCrashRow(ctx.viewState);
      ctx.composerUpdate();
    },
    unseenLinks: { files: () => openReview(ctx.viewState), questions: () => ctx.viewState.compose.handle?.revealQuestion() },
    receipts: true,
    onToolsChanged: () => ctx.viewState.handles.reviewPanel?.changed(),
    onViewport: (state) => {
      syncScrollbarWidth(app, timeline);
      ctx.viewState.handles.jumpToLatest?.update(state);
    },
  });
  if (cwd !== null) {
    ctx.viewState.handles.promptSearch = createPromptSearchPanel(middle, {
      request: () => {
        if (!ctx.chatConnectionLive()) return false;
        ctx.emit("chat/prompts", { chatId });
        return true;
      },
      choose: text => ctx.viewState.compose.handle?.insertText(text),
      transcript: timeline,
      restoreFocus: () => ctx.viewState.compose.handle?.focus(),
    });
    ctx.viewState.handles.savedPrompts = createSavedPromptsPanel(middle, {
      request: () => {
        if (!ctx.chatConnectionLive()) return false;
        ctx.emit("chat/saved-prompts", { chatId });
        return true;
      },
      draft: () => ctx.viewState.compose.handle?.input.value ?? "",
      save: (name, text) => ctx.emit("chat/saved-prompt-set", { chatId, name, text }),
      remove: name => ctx.emit("chat/saved-prompt-remove", { chatId, name }),
      choose: text => ctx.viewState.compose.handle?.insertText(text),
      transcript: timeline,
      restoreFocus: () => ctx.viewState.compose.handle?.focus(),
    });
    ctx.viewState.handles.ownPrompts = createOwnPromptsPanel(middle, {
      items: () => ctx.viewState.handles.timelineView?.items() ?? [],
      goTo: id => { ctx.viewState.handles.timelineView?.goTo(id); },
      transcript: timeline,
      restoreFocus: () => ctx.viewState.compose.handle?.focus(),
    });
    ctx.viewState.handles.quoteButton = createQuoteButton({
      container: middle, transcript: timeline,
      quote: text => {
        const composer = ctx.viewState.compose.handle;
        if (composer !== null && !composer.append(quoted(text)) && !composer.fits(quoted(text))) composer.showPasteRefusal(messageText("chat.message-full"));
      },
    });
    mountFindBar(ctx, { middle, timeline, restoreFocus: () => ctx.viewState.compose.handle?.focus() });
    mountReviewPanel(ctx, {
      comments: { notes: ctx.memory.reviewNotes(chatId), insert: text => ctx.viewState.compose.handle?.append(text) === true },
      middle, timeline, scope: "root", directory: header?.directory ?? cwd,
      restoreFocus: () => ctx.viewState.compose.handle?.focus(),
    });
  }
  // The browser shell reports its reading position on a
  // trailing scroll idle; the native mount (no capability) never attaches it,
  // and the consent shell's non-transcript timeline owns no reading position.
  if (ctx.capabilities.viewportReports === true && mountJumpToLatest) {
    ctx.viewState.handles.anchorReporter = createAnchorReporter({
      read: () => timelineAnchorRead(ctx.viewState),
      post: report => ctx.emit("chat/anchor", { ...report }),
      chatId: () => ctx.viewState.session.currentChatId,
    });
    const listener = (): void => ctx.viewState.handles.anchorReporter?.notifyScroll();
    timeline.addEventListener("scroll", listener, { passive: true });
    ctx.viewState.handles.anchorScroll = { element: timeline, listener };
  }
  // The pill mounts inside .middle, after [data-role='timeline'], so it
  // consumes no layout; one explicit activation is the only scroll path.
  disposeJumpToLatest(ctx.viewState);
  if (mountJumpToLatest) {
    const jumpToLatest = createJumpToLatest({
      onJump: () => ctx.viewState.handles.timelineView?.scrollToBottom(),
      focusNewest: () => ctx.viewState.handles.timelineView?.focusNewest() ?? false,
    });
    ctx.viewState.handles.jumpToLatest = jumpToLatest;
    middle.appendChild(jumpToLatest.root);
  }

  // The mounted composer owns textarea/Send/Stop, the preferred
  // height and the slash child; intents are chat-scoped and die with the handle.
  ctx.disposeComposer(); // The previous chat's listeners die with its view
  const c = createComposer({
    chatId,
    initialHeight: ctx.viewState.compose.height,
    heightSaved: ctx.viewState.compose.heightSaved,
    // Gate + live connection, browser shell only.
    sharedQueue: ctx.capabilities.sharedQueue === true,
    connectionLive: ctx.chatConnectionLive,
    longTexts: ctx.memory.longTexts,
    submission: ctx.memory.submissions.of(chatId),
    intents: {
      send: (text, attachmentIds, mode, sendAt) =>
        ctx.emit("chat/send", {
          chatId,
          text,
          ...(attachmentIds !== undefined && attachmentIds.length > 0 ? { attachmentIds } : {}),
          ...(mode === "send-now" ? { mode: "send-now" as const } : {}),
          ...(sendAt !== undefined ? { sendAt } : {}),
        }),
      draft: (text) => ctx.emit("chat/draft", { chatId, text }),
      attachClientFile: (p) =>
        ctx.emit("chat/attach-client-file", {
          chatId,
          bytesBase64: p.bytesBase64,
          name: p.name,
          ...(p.mimeType !== undefined ? { mimeType: p.mimeType } : {}),
        }),
      pasteImage: (p) =>
        ctx.emit("chat/attach-paste-image", {
          chatId,
          bytesBase64: p.bytesBase64,
          ...(p.mime !== undefined ? { mime: p.mime } : {}),
          ...(p.fileName !== undefined ? { fileName: p.fileName } : {}),
        }),
      pasteImageUri: (p) =>
        ctx.emit("chat/attach-paste-uri", {
          chatId,
          uri: p.uri,
          ...(p.fileName !== undefined ? { fileName: p.fileName } : {}),
        }),
      removeAttachment: (id) => ctx.emit("chat/attach-remove", { chatId, attachmentId: id }),
      cancelTurn: () => {
        ctx.viewState.session.cancelling = true; // no repeat cancellation until the next turn-phase op
        // The captured target rides the action — absent identity is
        // omitted (never a fake-empty target) and the host refuses it.
        const turnIdentity = ctx.viewState.session.turnIdentity;
        ctx.emit("chat/cancel-turn", { chatId, ...(turnIdentity !== null ? { generation: turnIdentity.generation, turnToken: turnIdentity.turnToken } : {}) });
      },
      cancelLoad: () => ctx.emit("chat/cancel-load", { chatId }),
      closeOptions: () => ctx.closeOptionsPanel(),
      heightChange: (px) => {
        ctx.viewState.compose.height = px;
        ctx.viewState.compose.heightSaved = true;
        ctx.persistComposerHeight(px);
        // The webview's setState dies with the webview — mirror host-side.
        ctx.emit("ui/composer-height", { px });
      },
      popupOpened: () => ctx.emit("chat/popup-state", { chatId, open: true }),
      popupClosed: () => ctx.emit("chat/popup-state", { chatId, open: ctx.viewState.session.optionsPanelOpen }),
      // Membership-checked queue intents (validated host-side).
      queueRemove: (id) => ctx.emit("chat/queue-remove", { chatId, id }),
      queueClear: (includeNext) => ctx.emit("chat/queue-clear", { chatId, ...(includeNext === true ? { includeNext: true as const } : {}) }),
      queueResume: () => ctx.emit("chat/queue-resume", { chatId }),
      queueUpdate: (id, change) => ctx.emit("chat/queue-update", { chatId, id, ...change }),
      queueSend: (id) => ctx.emit("chat/queue-send", { chatId, id }),
      limitContinue: (sendAt) => ctx.emit("chat/limit-continue", { chatId, ...(sendAt !== undefined ? { sendAt } : {}) }),
      limitDismiss: () => ctx.emit("chat/limit-dismiss", { chatId }),
      queueShow: (id) => ctx.emit("chat/queue-show", { chatId, id }),
      listFiles: (path) => {
        if (!ctx.chatConnectionLive()) return false;
        ctx.emit("chat/list-files", { chatId, path });
        return true;
      },
    },
  });
  ctx.viewState.compose.handle = c;
  // Fixed elicitation slot between the timeline and the composer.
  const slot = h("div");
  slot.dataset.role = "interaction-slot";
  // The interaction slot is not a broad live region.
  // The interaction-forms component owns the slot's cards —
  // keyed mounts, native group semantics, disposal with the view. A same-chat
  // re-shell re-mounts into the fresh slot keeping entry values (user input).
  let forms = ctx.viewState.interactions.forms;
  if (forms === null || forms.chatId !== chatId) {
    forms?.dispose();
    forms = createInteractionForms({
      chatId,
      capabilities: ctx.capabilities,
      onFormChange: (interactionId, values) => ctx.emit("chat/partial-form", { chatId, interactionId, values }),
      placeQuestion: (card, id, afterItemId, order) => ctx.viewState.interactions.questionTimeline?.place(card, id, afterItemId, true, order),
      intents: {
        permissionAnswer: (interactionId, optionId, remember) => ctx.emit("chat/permission-answer", { chatId, interactionId, optionId, ...(remember === true ? { remember } : {}) }),
        autoApproveToggle: (enabled) => ctx.emit("chat/auto-approve-toggle", { chatId, enabled }),
        elicitationAnswer: (interactionId, action, content) => ctx.emit("chat/elicitation-answer", {
          chatId,
          interactionId,
          action,
          ...(content !== undefined ? { content } : {}),
        }),
        urlOpen: (interactionId) => ctx.emit("chat/url-open", { chatId, interactionId }),
        openLocation: (interactionId, index) => ctx.emit("tool/open-location", { chatId, interactionId, index }),
        focusFallback: () => ctx.viewState.compose.handle?.focus(),
      },
    });
    ctx.viewState.interactions.forms = forms;
  }
  forms.mount(slot);
  ctx.formsUpdate(); // the slot starts empty; host pushes (gate-3 replay) refill it
  // The options-view component owns the panel's selects.
  const existingOptionsView = ctx.viewState.session.optionsView;
  if (ctx.capabilities.sessionOptions !== false && (existingOptionsView === null || existingOptionsView.chatId !== chatId)) {
    existingOptionsView?.dispose();
    ctx.viewState.session.optionsView = createOptionsView({
      chatId,
      capabilities: ctx.capabilities,
      intents: {
        select: (configId, value) => ctx.applyOptimisticPick(configId, value),
        toggleFavorite: (configId, value, favorite) =>
          ctx.emitFavoriteIntent(configId, value, favorite),
        autoApproveToggle: (enabled) => ctx.emit("chat/auto-approve-toggle", { chatId, enabled }),
        autoContinue: (mode) => ctx.emit("chat/limit-auto", { chatId, mode }),
        close: () => ctx.closeOptionsPanel(),
        focusOpener: () => ctx.findIdOr("options-opener")?.focus(),
        markerFor: (field) => ctx.markerFor(field),
      },
    });
  }
  const bottom = h("div");
  bottom.dataset.role = "bottom";
  // 06.1 layout rule 5: interactions area → resize handle → composer → context footer.
  // 06.1 step 2: the status bar (session controls + context stats) is always
  // visible, inside the composer toolbar.
  const statusBar = ctx.renderStatusBarDom();
  const notice = createContextNoticeBar({
    newChat: () => { if (ctx.capabilities.newChat !== undefined) ctx.capabilities.newChat(chatId); else ctx.emit("chat/new-chat", { chatId }); },
    compact: command => ctx.viewState.compose.handle?.runCommand(command) === true,
    dismiss: () => { ctx.memory.contextNotices.dismiss(chatId); ctx.updateContextNotice(); },
  });
  ctx.viewState.handles.contextNotice = notice;
  bottom.append(slot, notice.root, c.handle, c.root);
  // Stage 4: insert before Send so tab order matches the visual toolbar row.
  c.toolbar.insertBefore(statusBar, c.button);
  if (c.keyHint !== null) bottom.append(c.keyHint);
  app.appendChild(bottom);
  syncScrollbarWidth(app, timeline);

  ctx.renderLoadOverlay(); // Reconstruct from the snapshot envelope (reload-safe)
  if (typeof draft === "string") {
    // A restored '/'-prefixed draft shows the empty-state hint
    // immediately when this chat has no commands (never a popup on load).
    c.slash.setEmptyHint(draft.startsWith("/") && !draft.slice(1).includes(" ") && (ctx.viewState.session.availableCommands?.length ?? -1) === 0);
  }

  if (typeof draft === "string") c.setDraft(draft); // Verbatim restore, before user interaction
  if (carried !== null) c.restore(carried, draft ?? "");
  ctx.composerUpdate();
  ctx.updateContextNotice();
}
  return { mount: chatShell };
}
