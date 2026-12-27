// The ordered inbound frame pipeline. Stages run top to bottom; a stage's
// position, its early "stop" and its fall-through are the frame semantics.
// Never merge or reorder stages.

import type { ClientCommand } from "../wire/clientCommands.js";
import type { OverviewSnapshot } from "../agentOverview/contract.js";
import type { AgentsSnapshot } from "../agentsView/contract.js";
import { messageText } from "../messages/catalog.js";
import { retiredTabStoppedKeys, tabNoticeChatId } from "../messages/tabMessages.js";
import { decodeFrame } from "./frameDecoder.js";
import type { ShellFrames } from "./frameHandler.js";
import type { RevisionHandoff } from "./revisionHandoff.js";
import type { HostMessageFeed } from "./hostMessages.js";
import type { ShellNavigation } from "./navigation.js";
import type { Emitter } from "../util/emitter.js";
import { fieldsOf } from "../util/guards.js";
import type { ViewSessionState } from "./viewSessionState.js";
import type { ServerFrame } from "../wire/standaloneFrames.js";
import type { ClientSocket, MessageSurface, SurfaceState } from "./ports.js";

/** The connection fields the frame pipeline reads and writes; the record
 * itself is owned by `createApp`. */
type FrameRouterConnection = {
  lastOverviewSnapshot: OverviewSnapshot | undefined;
  pendingStripFocusChatId: string | undefined;
};

export type FrameRouterCtx = {
  readonly tabLifecycle: { handleSessionStatus(ws: ClientSocket, data: object): boolean };
  readonly SHELL_FRAME_HANDLERS: ShellFrames;
  readonly agentsListeners: Pick<Emitter<[AgentsSnapshot]>, "emit">;
  readonly connection: FrameRouterConnection;
  applyShellSelection(): void;
  readonly receipts: { renderRejected(): void };
  readonly overviewListeners: Pick<Emitter<[OverviewSnapshot]>, "emit">;
  readonly search: { renderResults(): void; focusAfterRootReveal(): void };
  readonly hostMessages: Pick<HostMessageFeed, "apply">;
  readonly shell: { readonly messages: Pick<MessageSurface, "entries" | "clear"> };
  readonly attention: {
    /** Runs before the renderer sees the frame; the result runs after it. */
    noteFrame(message: Record<string, unknown>): () => void;
    takeFocusAfterOtherAnswer(chatId: string): boolean;
    /** The removed card left focus nowhere; false when the user moved it. */
    focusIsStranded(): boolean;
    focusLosingAnswerTarget(): void;
  };
  readonly ack: {
    beginPresentation(): void;
    ackedRevision(chatId: string, childId: string | undefined): number;
    noteRenderedFrame(message: Record<string, unknown>): void;
  };
  readonly navigation: Pick<ShellNavigation, "requestedChatId" | "release">;
  readonly session: Pick<ViewSessionState, "awaitingNextInput" | "restoring" | "currentChatId" | "currentChildId">;
  announceOverview(text: string): void;
  show(state: SurfaceState): void;
  /** A notice refused a restore or launch while no chat is mounted. */
  showRefusedNotice(text: string): void;
  clearStoredChat(): void;
  readonly launcher: {
    isStarting(): boolean;
    hasPendingStart(): boolean;
    setStarting(starting: boolean): void;
    /** False when the form is gone: the notice is shown like any other. */
    reopenAfterFailure(reason: string): boolean;
  };
  /** The mounted chat renderer, if any; only its presence is read. */
  chatView(): unknown;
  readonly viewPresentation: { present(record: Record<string, unknown>): "continue" | "stop" };
  readonly revisionHandoff: Pick<RevisionHandoff, "accept">;
  postToHost(message: ClientCommand): void;
  readonly chatHead: {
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
    announceOverview, show, clearStoredChat, launcher, viewPresentation, revisionHandoff,
    postToHost, chatHead, bridgeListeners, noteConnectionInstalled,
  } = ctx;

  function lifecycleFirstStage(state: DecodedState): StageOutcome {
    const frame = state.frame;
    // The tab lifecycle frames come before every other branch, and
    // before the host message feed and the shell handlers' own stages.
    const lifecycleHandler = SHELL_FRAME_HANDLERS.get(frame.t);
    if (lifecycleHandler?.stage === "first") {
      lifecycleHandler.handle(frame);
      return "stop";
    }
    return "continue";
  }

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
        search.renderResults();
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
          attention.focusLosingAnswerTarget();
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

  function earlyShellStage(state: DecodedState): StageOutcome {
    const frame = state.frame;
    // Diagnostics are shell-owned and never enter the chat renderer.
    // These shell-owned
    // frames end here and never reach the shared chat renderer.
    const shellHandler = SHELL_FRAME_HANDLERS.get(frame.t);
    if (shellHandler?.stage === "early") {
      shellHandler.handle(frame);
      return "stop";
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
      announceOverview(frame.text.length > 0 ? frame.text : messageText("overview.none-need-input"));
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
      if (wasRestoring) clearStoredChat();
      show("authorized");
      ctx.showRefusedNotice(frame.text.length > 0 ? frame.text : messageText("restore.previous-unavailable"));
      return "stop";
    }
    return "continue";
  }

  function viewPresentationStage(state: DecodedState): StageOutcome {
    const record = state.record;
    if (viewPresentation.present(record) === "stop") return "stop";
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

  function lateShellStage(state: DecodedState): StageOutcome {
    const frame = state.frame;
    // Files frames are shell-owned — the last link of the
    // chain terminates them before the shared chat renderer.
    const lateHandler = SHELL_FRAME_HANDLERS.get(frame.t);
    if (lateHandler?.stage === "late") {
      lateHandler.handle(frame);
      return "stop";
    }
    return "continue";
  }

  function forwardStage(state: DecodedState): StageOutcome {
    const frame = state.frame;
    const record = state.record;
    // The first streamed AGENT row means the turn is visibly
    // underway; the host clears its own `Sending…` entry for the same fact (4C).
    chatHead.noteFrame(record);
    bridgeListeners.emit(frame);
    chatHead.syncControls(record);
    if (record.view === "show-chat" || record.view === "show-child") {
      chatHead.bindTranscriptEdge();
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
      search.focusAfterRootReveal();
    }
    return "continue";
  }

  /** The stage order is the frame semantics. */
  const STAGES: readonly FrameStage[] = [
    lifecycleFirstStage,
    agentsStage,
    overviewStage,
    hostMessagesStage,
    interactionsNoteStage,
    earlyShellStage,
    noticeResetStage,
    noticeAwaitingNextInputStage,
    noticeLauncherStartingStage,
    noticeNoChatViewStage,
    viewPresentationStage,
    unseenStage,
    revisionHandoffStage,
    lateShellStage,
    forwardStage,
    installedStage,
    ackStage,
    interactionsFocusApplyStage,
    stripFocusStage,
  ];

  function route(ws: ClientSocket, raw: string): void {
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
        if (stage(state) === "stop") return;
      }
    } catch (error) {
      console.error(`frameRouter: frame handler failed: ${error instanceof Error ? error.message : String(error)}`);
      ws.close();
    }
  }

  return { route };
}
