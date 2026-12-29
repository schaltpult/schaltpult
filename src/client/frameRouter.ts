// The ordered inbound frame pipeline. Stages run top to bottom; a stage's
// position, its early "stop" and its fall-through are the frame semantics.
// Never merge or reorder stages.

import type { ClientCommand } from "../wire/clientCommands.js";
import type { OverviewSnapshot } from "../agentOverview/contract.js";
import type { AgentsSnapshot } from "../agentsView/contract.js";
import { messageText } from "../messages/catalog.js";
import { retiredTabStoppedKeys, tabNoticeChatId } from "../messages/tabMessages.js";
import { decodeFrame } from "./frameDecoder.js";
import type { ShellFrameHandler, ShellFrames } from "./frameHandler.js";
import type { RevisionHandoff } from "./revisionHandoff.js";
import type { HostMessageFeed } from "./hostMessages.js";
import type { ShellNavigation } from "./navigation.js";
import type { Emitter } from "../util/emitter.js";
import { fieldsOf } from "../util/guards.js";
import type { ViewSessionState } from "./viewSessionState.js";
import type { ServerFrame } from "../wire/standaloneFrames.js";
import type { AttentionPort, ClientSocket, LauncherPort, MessageSurface, SearchPort, SurfaceState } from "./ports.js";
import type { ReadAcks } from "./readAcks.js";
import type { ReceiptsFeature } from "./receipts.js";
import type { TabLifecycleFeature } from "./tabLifecycle.js";
import type { ViewPresentationFeature } from "./viewPresentation.js";
import { errorMessage } from "../util/errorMessage.js";

/** The connection fields the frame pipeline reads and writes; the record
 * itself is owned by `createApp`. */
type FrameRouterConnection = {
  lastOverviewSnapshot: OverviewSnapshot | undefined;
  pendingStripFocusChatId: string | undefined;
};

export type FrameRouterCtx = {
  readonly tabLifecycle: Pick<TabLifecycleFeature, "handleSessionStatus">;
  readonly SHELL_FRAME_HANDLERS: ShellFrames;
  readonly agentsListeners: Pick<Emitter<[AgentsSnapshot]>, "emit">;
  readonly connection: FrameRouterConnection;
  applyShellSelection(): void;
  readonly receipts: Pick<ReceiptsFeature, "renderRejected">;
  readonly overviewListeners: Pick<Emitter<[OverviewSnapshot]>, "emit">;
  readonly search?: SearchPort;
  readonly hostMessages: Pick<HostMessageFeed, "apply">;
  readonly shell: { readonly messages: Pick<MessageSurface, "entries" | "clear"> };
  readonly attention: AttentionPort;
  readonly ack: Pick<ReadAcks, "beginPresentation" | "ackedRevision" | "noteRenderedFrame">;
  readonly navigation: Pick<ShellNavigation, "requestedChatId" | "release">;
  readonly session: Pick<ViewSessionState, "awaitingNextInput" | "restoring" | "currentChatId" | "currentChildId">;
  announceOverview?(text: string): void;
  show(state: SurfaceState): void;
  /** A notice refused a restore or launch while no chat is mounted. */
  showRefusedNotice(text: string): void;
  clearStoredChat?(): void;
  readonly launcher: LauncherPort;
  /** The mounted chat renderer, if any; only its presence is read. */
  chatView(): unknown;
  readonly viewPresentation: Pick<ViewPresentationFeature, "present">;
  readonly revisionHandoff: Pick<RevisionHandoff, "accept">;
  postToHost(message: ClientCommand): void;
  readonly chatHead?: {
    noteFrame(message: Record<string, unknown>): void;
    syncControls(message: Record<string, unknown>): void;
    bindTranscriptEdge(): void;
  };
  readonly bridgeListeners: Pick<Emitter<[unknown]>, "emit">;
  noteConnectionInstalled(message: Record<string, unknown>): void;
};

export type FrameRouter = {
  route(ws: ClientSocket, raw: string): void;
};

type DecodedState = {
  readonly ws: ClientSocket;
  readonly frame: ServerFrame;
  readonly record: Record<string, unknown>;
  interactionsFocus?: () => void;
};

type StageOutcome = "continue" | "stop";
type FrameStage = (state: DecodedState) => StageOutcome;

export function createFrameRouter(ctx: FrameRouterCtx): FrameRouter {
  const {
    tabLifecycle, SHELL_FRAME_HANDLERS, agentsListeners, connection, applyShellSelection, receipts,
    overviewListeners, search, hostMessages, shell, attention, ack, navigation, session,
    announceOverview, show, launcher, viewPresentation, revisionHandoff,
    postToHost, chatHead, bridgeListeners, noteConnectionInstalled,
  } = ctx;

  /** One shell-registry stage: frames the registry files under `stage` stop here. */
  const shellStageOf = (stage: ShellFrameHandler["stage"], after?: (state: DecodedState) => void): FrameStage => state => {
    const frame = state.frame;
    const handler = SHELL_FRAME_HANDLERS.get(frame.t);
    if (handler?.stage !== stage) return "continue";
    handler.handle(frame);
    after?.(state);
    return "stop";
  };

  function agentsStage(state: DecodedState): StageOutcome {
    const frame = state.frame;
    // Shared Agents snapshots reach the mounted component and never
    // enter the chat renderer or trigger a chat mount.
    if (frame.t === "agents") {
      if (frame.snapshot !== undefined) agentsListeners.emit(frame.snapshot);
      return "stop";
    }
    return "continue";
  }

  function overviewStage(state: DecodedState): StageOutcome {
    const frame = state.frame;
    // Roots snapshots feed the rail; they never mount the chat view.
    if (frame.t === "overview") {
      const snapshot = frame.snapshot;
      if (snapshot !== undefined) {
        connection.lastOverviewSnapshot = snapshot;
        applyShellSelection();
        // A live rename updates the slot's labels in place.
        receipts.renderRejected();
        overviewListeners.emit(snapshot);
        // Search is a projection of THIS snapshot; a background patch
        // updates results in place and never moves the typed query.
        search?.renderResults();
      }
      return "stop";
    }
    return "continue";
  }

  function hostMessagesStage(state: DecodedState): StageOutcome {
    const frame = state.frame;
    const record = state.record;
    // The host MessageCenter's frames (3A) feed the window's one bar whether or
    // not a chat is mounted: they never reach the chat renderer.
    if (hostMessages.apply(record)) {
      // The host's stop sentence speaks for the stop (4C); another tab's
      // transient "Stopped in another tab" notice yields the line to it
      // (it is already in Recent, and was silent).
      const code = record.t === "message/set" ? fieldsOf(record.message).code : undefined;
      for (const key of retiredTabStoppedKeys(code, shell.messages.entries())) shell.messages.clear(key);
      // The answered notice proves another tab settled a card whose
      // controls had focus here. Move once, only if the removal left focus
      // stranded — never steal a focus the user moved.
      if (frame.t === "message/set" && frame.message.code === "tab.answered" && typeof frame.message.key === "string") {
        const chatId = tabNoticeChatId(frame.message.key);
        if (chatId !== undefined && attention.takeFocusAfterOtherAnswer(chatId) && attention.focusIsStranded()) {
          // This is a host-driven focus fallback, never a user
          // interaction — it must not open the read-ack gate.
          // Defensive: no browser race reaches this branch today.
          ack.beginPresentation();
          attention.focusLosingAnswerTarget?.();
        }
      }
      return "stop";
    }
    return "continue";
  }

  function interactionsNoteStage(state: DecodedState): StageOutcome {
    const frame = state.frame;
    const record = state.record;
    if (frame.t === "interactions") {
      state.interactionsFocus = attention.noteFrame(record);
    }
    return "continue";
  }

  function noticeResetStage(state: DecodedState): StageOutcome {
    const frame = state.frame;
    // A refused activation never moves focus to a card; its one
    // refusal notice also releases the outstanding navigation request.
    if (frame.t === "notice") {
      connection.pendingStripFocusChatId = undefined;
      const requested = navigation.requestedChatId();
      if (
        frame.code === "chat.previous-not-live"
        && requested !== undefined
        && (frame.chatId === undefined || frame.chatId === requested)
      ) navigation.release();
    }
    return "continue";
  }

  function noticeAwaitingNextInputStage(state: DecodedState): StageOutcome {
    const frame = state.frame;
    // The truthful no-target answer to a reveal request is
    // announced by the shared overview status, never treated as a refusal.
    if (frame.t === "notice" && session.awaitingNextInput) {
      session.awaitingNextInput = false;
      announceOverview?.(frame.text.length > 0 ? frame.text : messageText("overview.none-need-input"));
      return "stop";
    }
    return "continue";
  }

  function noticeLauncherStartingStage(state: DecodedState): StageOutcome {
    const frame = state.frame;
    // A `notice` is never correlated to a failed-row activation
    // (the host answers a refused activation silently), so it is NOT
    // consumed here. A refused or lost activation is released by the
    // timeout / connection-loss reset on `pendingFailedPresentation`.
    // A refused start reopens the same launcher with
    // the same agent/directory and the destructive reason; it creates nothing.
    const launchFailureNotice = frame.t === "notice"
      && (frame.code === "launch.failed" || frame.code === "launch.already-starting");
    if (frame.t === "notice" && (launcher.isStarting() || (launchFailureNotice && launcher.hasPendingStart()))) {
      launcher.setStarting(false);
      return launcher.reopenAfterFailure(frame.text) ? "stop" : "continue";
    }
    return "continue";
  }

  function noticeNoChatViewStage(state: DecodedState): StageOutcome {
    const frame = state.frame;
    // A notice that answers a refused restore keeps the launcher surface;
    // mounting the chat shell here would strand the tab with no project
    // form and no live chat.
    // A notice without a mounted chat answers a refused launch/restore;
    // keep the launcher surface instead of mounting an empty timeline.
    if (frame.t === "notice" && !ctx.chatView()) {
      const wasRestoring = session.restoring;
      session.restoring = false;
      if (wasRestoring) ctx.clearStoredChat?.();
      show("authorized");
      ctx.showRefusedNotice(frame.text.length > 0 ? frame.text : messageText("restore.previous-unavailable"));
      return "stop";
    }
    return "continue";
  }

  function viewPresentationStage(state: DecodedState): StageOutcome {
    const record = state.record;
    if (viewPresentation.present(record) === "stop") {
      // The welcome surface without a mounted chat is a complete base, though
      // the stage stops before the install suffix.
      if (record.view === "welcome" && !ctx.chatView()) noteConnectionInstalled(record);
      return "stop";
    }
    return "continue";
  }

  function unseenStage(state: DecodedState): StageOutcome {
    const frame = state.frame;
    // An `unseen` marker this tab's own monotonic ack has
    // already cleared must not flash back in flight; the server's next
    // frame stays authoritative. Null and newer revisions pass unchanged.
    if (frame.t === "unseen") {
      const chatId = frame.chatId;
      const revision = frame.firstUnseen?.revision;
      if (
        typeof chatId === "string"
        && typeof revision === "number"
        && revision <= ack.ackedRevision(chatId, undefined)
      ) return "stop";
    }
    return "continue";
  }

  function revisionHandoffStage(state: DecodedState): StageOutcome {
    const record = state.record;
    // The per-root and per-child revision handoff: duplicate dropped, a
    // gap never forwarded and asks for one silent resync.
    const handoff = revisionHandoff.accept(record, { chatId: session.currentChatId, childId: session.currentChildId });
    if (handoff.kind === "resync") postToHost(handoff.request);
    if (handoff.kind !== "forward") return "stop";
    return "continue";
  }

  function forwardStage(state: DecodedState): StageOutcome {
    const frame = state.frame;
    const record = state.record;
    // The first streamed AGENT row means the turn is visibly
    // underway; the host clears its own `Sending…` entry for the same fact (4C).
    chatHead?.noteFrame(record);
    bridgeListeners.emit(frame);
    chatHead?.syncControls(record);
    if (record.view === "show-chat" || record.view === "show-child") {
      chatHead?.bindTranscriptEdge();
    }
    return "continue";
  }

  function installedStage(state: DecodedState): StageOutcome {
    const record = state.record;
    // The base installs in the same task as the forwarded
    // frame; only then is the connection live again.
    noteConnectionInstalled(record);
    return "continue";
  }

  function ackStage(state: DecodedState): StageOutcome {
    const record = state.record;
    // Only after the renderer received the frame does the tab hold
    // a rendered revision it may acknowledge.
    ack.noteRenderedFrame(record);
    return "continue";
  }

  function interactionsFocusApplyStage(state: DecodedState): StageOutcome {
    state.interactionsFocus?.();
    return "continue";
  }

  function stripFocusStage(state: DecodedState): StageOutcome {
    const record = state.record;
    // Focus moves ONCE, after the host-confirmed
    // presentation of the root the strip row asked for.
    if (
      connection.pendingStripFocusChatId !== undefined
      && record.view === "show-chat"
      && record.chatId === connection.pendingStripFocusChatId
    ) {
      connection.pendingStripFocusChatId = undefined;
      search?.focusAfterRootReveal();
    }
    return "continue";
  }

  type NamedFrameStage = { readonly name: string; readonly run: FrameStage };

  /** The stage order is the frame semantics. */
  const STAGES: readonly NamedFrameStage[] = [
    { name: "lifecycle-first", run: shellStageOf("first") },
    { name: "agents", run: agentsStage },
    { name: "overview", run: overviewStage },
    { name: "host-messages", run: hostMessagesStage },
    { name: "interactions-note", run: interactionsNoteStage },
    // An early frame that is itself a base (a stopped surface, a welcome) runs
    // the one install step; every other early tag is ignored by the hook.
    { name: "early-shell", run: shellStageOf("early", state => noteConnectionInstalled(state.record)) },
    { name: "notice-reset", run: noticeResetStage },
    { name: "notice-awaiting-next-input", run: noticeAwaitingNextInputStage },
    { name: "notice-launcher-starting", run: noticeLauncherStartingStage },
    { name: "notice-no-chat-view", run: noticeNoChatViewStage },
    { name: "view-presentation", run: viewPresentationStage },
    { name: "unseen", run: unseenStage },
    { name: "revision-handoff", run: revisionHandoffStage },
    { name: "late-shell", run: shellStageOf("late") },
    { name: "forward", run: forwardStage },
    { name: "installed", run: installedStage },
    { name: "ack", run: ackStage },
    { name: "interactions-focus-apply", run: interactionsFocusApplyStage },
    { name: "strip-focus", run: stripFocusStage },
  ];

  function route(ws: ClientSocket, raw: string): void {
    let stageName: string | undefined;
    try {
      const data: unknown = JSON.parse(raw);
      if (!data || typeof data !== "object") { ws.close(); return; }
      if (tabLifecycle.handleSessionStatus(ws, data)) return;
      // Host→view messages feed the shared renderer (mounted on first view).
      const decoded = decodeFrame(data);
      if (decoded.kind === "ignored") return;
      const frame = decoded.frame;
      // One open record for the shell handlers and the old defensive reads;
      // every typed variant above reaches it without a cast at the call site.
      const record: Record<string, unknown> = frame;
      const state: DecodedState = { ws, frame, record };
      for (const stage of STAGES) {
        stageName = stage.name;
        if (stage.run(state) === "stop") return;
      }
    } catch (error) {
      const where = stageName === undefined ? "frame handler" : `${stageName} stage`;
      console.error(`frameRouter: ${where} failed: ${errorMessage(error)}`);
      ws.close();
    }
  }

  return { route };
}
