// Q-7: the view-frame presentation stretch out of `openSocket`'s message
// handler: consent, welcome with and without a mounted chat, the superseded
// `show-chat` drop, the chat mount swap and the refresh memory. It runs at the
// position the inline stretch held (after the launcher-surface notice branches,
// before the `unseen` filter and the revision handoff) and runs for EVERY frame
// that reaches it, not only view frames: `ensure` and `beginPresentation` are
// part of the pipeline for snapshot and op frames too.
//
// Each view has its own named step. The order in which a step calls the other
// features is itself behaviour; keep it.

import type { ChatDisplay } from "./ackGate.js";
import type { ShellNavigation } from "./navigation.js";
import { setPresentedChat, showChatSelection, showChildSelection } from "./presentedChat.js";
import type { ViewSessionState } from "./viewSessionState.js";

/** `session` is the one view-session record owned by `createApp`; the pipeline reads and writes its fields directly. */
type ViewPresentationFeatureCtx = {
  /** Bring the chat region to the front, over a launcher or start page. */
  showChatSurface?(): void;
  display(): ChatDisplay | undefined;
  /** A live chat replaces every "this conversation ended" surface. */
  clearEndedSurfaces(): void;
  readonly navigation: ShellNavigation;
  readonly chatMount: {
    /** Another root replaces the presented one. */
    switchRoot?(): void;
    /** Mount the chat renderer if it is not mounted. */
    ensure(): void;
    consumeFocusAfterSwitch?(): void;
    applyRestoredDraft(): void;
  };
  readonly ack: { beginPresentation(): void; forgetDisplayedChild(): void; scheduleMeasure(): void };
  readonly launcher: {
    setStarting(starting: boolean): void;
    conversationPresented?(chatId: string, startId: string | undefined): void;
    clearPendingPrompt?(): void;
  };
  readonly stop: { resetForChat?(): void; onChatPresented(chatId: string | undefined): void };
  readonly failed?: { onChatPresented?(chatId: string): void };
  readonly projects?: { renderRecents?(): void };
  chatView(): unknown;
  readonly session: ViewSessionState;
  rememberChat?(chatId: string): void;
  clearStoredChat?(): void;
  welcome?(): void;
  setDisplay(state: ChatDisplay): void;
  clearLoadingConversation(): void;
  applyShellSelection(): void;
};

/** `stop` ends the frame's pass through the pipeline (the old early `return`). */
type ViewPresentationOutcome = "continue" | "stop";

export type ViewPresentationFeature = {
  present(record: Record<string, unknown>): ViewPresentationOutcome;
};

export function createViewPresentationFeature(ctx: ViewPresentationFeatureCtx): ViewPresentationFeature {
  /** The mount, its handshake and the focus restore are all presentation, never a read receipt. */
  function beginPresentation(): ViewPresentationOutcome {
    ctx.ack.beginPresentation();
    ctx.chatMount.ensure();
    ctx.chatMount.consumeFocusAfterSwitch?.();
    return "continue";
  }

  /** A welcome ends any start in flight and its queued first message, whether
   * a chat view stays mounted behind it (declined consent) or not. */
  function onWelcome(): ViewPresentationOutcome {
    // A surface without a chat withdraws an open stop card for another chat.
    ctx.stop.onChatPresented(undefined);
    ctx.launcher.setStarting(false);
    ctx.launcher.clearPendingPrompt?.();
    // A welcome view on a tab without a mounted chat belongs to the
    // launcher shell; mounting the renderer would strand an empty timeline.
    if (!ctx.chatView()) {
      // A resume can resolve to the launcher even when this tab held a chat
      // hint (the token is the resume authority). Drop the stale hint so a
      // later reload does not re-send it, and leave the loading display.
      if (ctx.session.restoring) {
        ctx.session.restoring = false;
        ctx.clearStoredChat?.();
        ctx.welcome?.();
      }
      // A welcome frame presents no chat, so a pending switch is over. The
      // router runs the base-install step for this welcome after the stage.
      ctx.clearLoadingConversation();
      return "stop";
    }
    // A welcome frame also replaces what a MOUNTED view shows
    // (e.g. a declined consent card). Without this the display would keep
    // claiming consent/live and the pending strip would stay hidden.
    // The host shows no chat now: a start names no source chat, and the
    // chat's own requests are listed like those of any other chat.
    if (ctx.session.currentChatId !== undefined) {
      ctx.ack.forgetDisplayedChild();
      setPresentedChat({ view: ctx.session }, undefined);
      ctx.applyShellSelection();
    }
    const display = ctx.display();
    if (display !== "launcher" && display !== "stopped") ctx.setDisplay("empty");
    return beginPresentation();
  }

  /** An unanswered consent card hides the strip — a navigation surface must
   * not silently abandon it. The display state carries that fact, so the strip
   * and the ack predicate agree. */
  function onConsent(): ViewPresentationOutcome {
    ctx.stop.onChatPresented(undefined);
    // The consent card renders in the chat mount; it must be visible
    // even when a live chat was already mounted behind the launch.
    // The host answered the start, so it is no longer awaiting a reply.
    ctx.launcher.setStarting(false);
    ctx.showChatSurface?.();
    ctx.setDisplay("consent");
    return beginPresentation();
  }

  function onAddForm(): ViewPresentationOutcome {
    ctx.stop.onChatPresented(undefined);
    return beginPresentation();
  }

  /** `show-chat` / `show-child`: switching roots replaces only the Chat
   * region's mount; a child view is a presentation of the same root. */
  function onChatSurface(record: Record<string, unknown>, view: "show-chat" | "show-child"): ViewPresentationOutcome {
    // A completion for a superseded selection is dropped whole — no mount
    // swap, no title, no card, no transcript.
    if (view === "show-chat") {
      const nextChatId = record.chatId;
      if (typeof nextChatId === "string" && !ctx.navigation.accepts(nextChatId)) return "stop";
    }
    const nextChatId = record.chatId;
    ctx.stop.onChatPresented(typeof nextChatId === "string" ? nextChatId : undefined);
    if (typeof nextChatId === "string") ctx.navigation.settle(nextChatId);
    if (typeof nextChatId === "string" && ctx.session.currentChatId !== undefined && ctx.session.currentChatId !== nextChatId && ctx.chatView()) {
      ctx.chatMount.switchRoot?.();
    }
    beginPresentation();
    // Remember the presented chat for a refresh re-presentation —
    // the server revalidates it against live runtime facts, never trust.
    const chatId = record.chatId;
    const cwd = record.cwd;
    ctx.session.restoring = false;
    ctx.session.awaitingNextInput = false;
    ctx.launcher.setStarting(false);
    ctx.clearEndedSurfaces();
    if (typeof chatId === "string") {
      const presented = view === "show-child"
        ? showChildSelection(chatId, record.childId)
        : showChatSelection(chatId);
      const nextChildId = presented?.childId;
      // A different displayed child (or the root) drops the base.
      // The ack gate is observed on the (chat, child)
      // pair, so a child transition must re-observe before the new
      // child's snapshot can be acknowledged.
      const childChanged = nextChildId !== ctx.session.currentChildId;
      if (childChanged) {
        ctx.ack.forgetDisplayedChild();
      }
      setPresentedChat({ view: ctx.session }, presented);
      if (childChanged) ctx.ack.scheduleMeasure();
      ctx.stop.resetForChat?.();
      ctx.applyShellSelection();
      // The host-confirmed presentation is the only path to live.
      ctx.setDisplay("live");
      // The switch is no longer pending; clear its own line only.
      ctx.clearLoadingConversation();
      // The activation's confirmed presentation.
      ctx.failed?.onChatPresented?.(chatId);
      if (view === "show-chat") {
        const startId = typeof record.startId === "string" ? record.startId : undefined;
        ctx.launcher.conversationPresented?.(chatId, startId);
      }
    }
    // The confirmed cwd is the canonical project directory; fill a hint
    // restored from an older tab format that omitted it.
    const selection = ctx.session.selection;
    if (typeof cwd === "string" && cwd.length > 0 && selection.kind === "present" && selection.canonicalDir === "") {
      ctx.session.selection = { kind: "present", projectId: selection.projectId, canonicalDir: cwd };
    }
    if (typeof chatId === "string" && ctx.session.selection.kind === "present") {
      ctx.rememberChat?.(chatId);
    }
    // The child view carries no draft (draft: null); the
    // root's retained text is restored by the show-chat frame that
    // returns to it.
    if (view === "show-chat") ctx.chatMount.applyRestoredDraft();
    // The tab is now locked to one project: drop the same-tab Open rows.
    ctx.projects?.renderRecents?.();
    return "continue";
  }

  function present(record: Record<string, unknown>): ViewPresentationOutcome {
    switch (record.view) {
      case "welcome": return onWelcome();
      case "consent": return onConsent();
      case "add-form": return onAddForm();
      case "show-chat": return onChatSurface(record, "show-chat");
      case "show-child": return onChatSurface(record, "show-child");
      default: return beginPresentation();
    }
  }

  return { present };
}
