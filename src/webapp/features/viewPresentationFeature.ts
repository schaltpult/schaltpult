// Q-7: the view-frame presentation stretch out of `openSocket`'s message
// handler: consent, welcome with and without a mounted chat, the superseded
// `show-chat` drop, the chat mount swap and the refresh memory. The moved body
// is the pre-move text; only module-scope reads became `ctx.*`. It runs at the
// position the inline stretch held (after the launcher-surface notice branches,
// before the `unseen` filter and the revision handoff) and runs for EVERY frame
// that reaches it, not only view frames: `ensure` and `beginPresentation` are
// part of the pipeline for snapshot and op frames too.

import type { ChatDisplay } from "../ackGate.js";
import type { Reconnect } from "../reconnect.js";
import type { ShellController } from "../shell.js";
import type { ShellNavigation } from "../navigation.js";
import type { ChatMountFeature } from "./chatMountFeature.js";
import type { FailedWorkFeature } from "./failedWorkFeature.js";
import type { LauncherFeature } from "./launcherFeature.js";
import type { ProjectsFeature } from "./projectsFeature.js";
import type { ReadAckFeature } from "./readAckFeature.js";
import type { ReceiptsFeature } from "./receiptsFeature.js";
import type { StopFeature } from "./stopFeature.js";
import type { ViewSessionState } from "../viewSessionState.js";

/** `session` is the one view-session record owned by `createApp`; the pipeline reads and writes its fields directly. */
export type ViewPresentationFeatureCtx = {
  readonly shell: ShellController;
  readonly navigation: ShellNavigation;
  readonly chatMount: ChatMountFeature;
  readonly ack: ReadAckFeature;
  readonly launcher: Pick<LauncherFeature, "setStarting" | "conversationPresented" | "clearPendingPrompt">;
  readonly stop: Pick<StopFeature, "stopEnded" | "stopExpired" | "stoppedWork" | "stoppedWorkHasAction" | "resetForChat" | "onChatPresented">;
  readonly receipts: Pick<ReceiptsFeature, "clearResumeEnded">;
  readonly failed: Pick<FailedWorkFeature, "onChatPresented">;
  readonly projects: Pick<ProjectsFeature, "renderRecents">;
  chatView(): unknown;
  reconnect(): Reconnect | undefined;
  readonly session: ViewSessionState;
  rememberChat(chatId: string): void;
  clearStoredChat(): void;
  welcome(): void;
  setDisplay(state: ChatDisplay): void;
  clearLoadingConversation(): void;
  applyShellSelection(): void;
};

/** `stop` ends the frame's pass through the pipeline (the old early `return`). */
export type ViewPresentationOutcome = "continue" | "stop";

export type ViewPresentationFeature = {
  present(record: Record<string, unknown>): ViewPresentationOutcome;
};

export function createViewPresentationFeature(ctx: ViewPresentationFeatureCtx): ViewPresentationFeature {
  function present(record: Record<string, unknown>): ViewPresentationOutcome {
    const presentedView = record.view;
    const presentsChatSurface = presentedView === "show-chat" || presentedView === "show-child";
    // A surface without a chat withdraws an open stop card for another chat.
    if (presentedView === "welcome" || presentedView === "consent" || presentedView === "add-form") {
      ctx.stop.onChatPresented(undefined);
    }
    // A welcome view ends any start in flight and its queued first message,
    // whether a chat view stays mounted behind it (declined consent) or not.
    if (record.view === "welcome") {
      ctx.launcher.setStarting(false);
      ctx.launcher.clearPendingPrompt();
    }
    // An unanswered consent card hides the strip — a
    // navigation surface must not silently abandon it. The display
    // state carries that fact, so the strip and the ack predicate agree.
    if (record.view === "consent") {
      // The consent card renders in the chat mount; it must be visible
      // even when a live chat was already mounted behind the launch.
      // The host answered the start, so it is no longer awaiting a reply.
      ctx.launcher.setStarting(false);
      ctx.shell.showSurface("chat");
      ctx.setDisplay("consent");
    }
    // A welcome view on a tab without a mounted chat belongs to the
    // launcher shell; mounting the renderer would strand an empty timeline.
    if (record.view === "welcome" && !ctx.chatView()) {
      // A resume can resolve to the launcher even when this tab held a chat
      // hint (the token is the resume authority). Drop the stale hint so a
      // later reload does not re-send it, and leave the loading display.
      if (ctx.session.restoring) {
        ctx.session.restoring = false;
        ctx.clearStoredChat();
        ctx.welcome();
      }
      // A welcome frame presents no chat, so a pending switch is over.
      ctx.clearLoadingConversation();
      // The launcher surface is a complete base for the connection.
      ctx.reconnect()?.installed();
      return "stop";
    }
    // A welcome frame also replaces what a MOUNTED view shows
    // (e.g. a declined consent card). Without this the display would keep
    // claiming consent/live and the pending strip would stay hidden.
    if (record.view === "welcome" && ctx.chatView()) {
      const display = ctx.shell.regions.chat.dataset.display;
      if (display !== "launcher" && display !== "stopped") ctx.setDisplay("empty");
    }
    // A truthful stop is announced through the one
    // chat status line, naming whatever the host showed in its place.
    // A completion for a superseded selection is
    // dropped whole — no mount swap, no title, no card, no transcript.
    if (record.view === "show-chat") {
      const nextChatId = record.chatId;
      if (typeof nextChatId === "string" && !ctx.navigation.accepts(nextChatId)) return "stop";
    }
    // Switching roots replaces only the Chat region's mount.
    // A child view is a presentation of the same root.
    if (presentsChatSurface) {
      const nextChatId = record.chatId;
      ctx.stop.onChatPresented(typeof nextChatId === "string" ? nextChatId : undefined);
      if (typeof nextChatId === "string") ctx.navigation.settle(nextChatId);
      if (typeof nextChatId === "string" && ctx.session.currentChatId !== undefined && ctx.session.currentChatId !== nextChatId && ctx.chatView()) {
        ctx.chatMount.switchRoot();
      }
    }
    // The mount, its handshake and the focus restore below are all
    // presentation, never a read receipt.
    ctx.ack.beginPresentation();
    ctx.chatMount.ensure();
    ctx.chatMount.consumeFocusAfterSwitch();
    // Remember the presented chat for a refresh re-presentation —
    // the server revalidates it against live runtime facts, never trust.
    if (presentsChatSurface) {
      const chatId = record.chatId;
      const cwd = record.cwd;
      ctx.session.restoring = false;
      ctx.session.awaitingNextInput = false;
      ctx.launcher.setStarting(false);
      ctx.stop.stopEnded.hidden = true;
      ctx.stop.stopExpired.hidden = true;
      // A live root replaces the ended surface.
      ctx.shell.regions.resumeEnded.hidden = true;
      ctx.receipts.clearResumeEnded();
      // The host-confirmed chat supersedes an empty stopped-work surface;
      // retained work with remaining actions stays reachable.
      ctx.stop.stoppedWork.hidden = !ctx.stop.stoppedWorkHasAction();
      if (typeof chatId === "string") {
        const nextChildId = presentedView === "show-child"
          && typeof record.childId === "string"
          ? record.childId
          : undefined;
        // A different displayed child (or the root) drops the base.
        // The ack gate is observed on the (chat, child)
        // pair, so a child transition must re-observe before the new
        // child's snapshot can be acknowledged.
        const childChanged = nextChildId !== ctx.session.currentChildId;
        if (childChanged) {
          ctx.ack.forgetDisplayedChild();
        }
        ctx.session.currentChatId = chatId;
        ctx.session.currentChildId = nextChildId;
        if (childChanged) ctx.ack.scheduleMeasure();
        ctx.stop.resetForChat();
        ctx.applyShellSelection();
        // The host-confirmed presentation is the only path to live.
        ctx.setDisplay("live");
        // The switch is no longer pending; clear its own line only.
        ctx.clearLoadingConversation();
        // The activation's confirmed presentation.
        ctx.failed.onChatPresented(chatId);
        if (presentedView === "show-chat") {
          const startId = typeof record.startId === "string" ? record.startId : undefined;
          ctx.launcher.conversationPresented(chatId, startId);
        }
      }
      // The confirmed cwd is the canonical project directory; fill a hint
      // restored from an older tab format that omitted it.
      const selection = ctx.session.selection;
      if (typeof cwd === "string" && cwd.length > 0 && selection.kind === "present" && selection.canonicalDir === "") {
        ctx.session.selection = { kind: "present", projectId: selection.projectId, canonicalDir: cwd };
      }
      if (typeof chatId === "string" && ctx.session.selection.kind === "present") {
        ctx.rememberChat(chatId);
      }
      // The child view carries no draft (draft: null); the
      // root's retained text is restored by the show-chat frame that
      // returns to it.
      if (presentedView === "show-chat") ctx.chatMount.applyRestoredDraft();
      // The tab is now locked to one project: drop the same-tab Open rows.
      ctx.projects.renderRecents();
    }
    return "continue";
  }

  return { present };
}
