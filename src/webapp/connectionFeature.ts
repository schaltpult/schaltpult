// Connection feature: socket open and listeners, the session auth probe, the
// read-only connection gating and the install hook. The connection record owns
// the live socket, reconnect machine, probe counters and snapshot/strip handoff.

import type { OverviewSnapshot } from "../agentOverview/contract.js";
import { CAPTURED_CONTROL_SELECTORS } from "./capturedOffline.js";
import { createConnectionGating, REJECTED_RESTORE_CONTROL_SELECTOR } from "./connectionGating.js";
import { createFrameRouter, type FrameRouterCtx } from "./frameRouter.js";
import type { LocalDraft } from "./resumeInstall.js";
import type { DiagnosticsFeature } from "./features/diagnosticsFeature.js";
import type { DuplicateFeature } from "./features/duplicateFeature.js";
import type { FailedWorkFeature } from "./features/failedWorkFeature.js";
import type { ReceiptsFeature } from "./features/receiptsFeature.js";
import type { TabLifecycleFeature } from "./features/tabLifecycleFeature.js";
import type { StatusSink } from "../messages/deliveryMessages.js";
import { LOCAL_KEYS } from "./localMessages.js";
import type { ConnectionState as ReconnectState, Reconnect } from "./reconnect.js";
import type { ShellController } from "./shell.js";
import type { ViewSessionState } from "./viewSessionState.js";

type State = "connecting" | "authorized" | "unauthorized" | "disconnected";

/** The app's one connection record: socket, reconnect authority, surface
 * state, probe counters and the snapshot/strip handoff. Every reader and
 * writer goes through this object so moved code never captures a stale value. */
export type ConnectionState = {
  state: State;
  socket: WebSocket | undefined;
  reconnect: Reconnect | undefined;
  probeSeq: number;
  probeFailures: number;
  pendingStripFocusChatId: string | undefined;
  lastOverviewSnapshot: OverviewSnapshot | undefined;
};

/** The router ctx minus the install hook, which this feature owns. */
export type ConnectionFeatureCtx = Omit<FrameRouterCtx, "noteConnectionInstalled"> & {
  readonly root: HTMLElement;
  readonly localDraft: Pick<LocalDraft, "settleEpisode">;
  readonly shell: Pick<ShellController, "regions" | "messages">;
  readonly session: Pick<ViewSessionState, "currentChatId" | "awaitingNextInput" | "restoring" | "currentChildId" | "selection">;
  readonly connection: ConnectionState;
  readonly receipts: Pick<ReceiptsFeature,
    "resetForConnection" | "noteInstall" | "beginEpisode" | "drainQueued" | "pendingRestore"
    | "presentedComposer" | "continueRestore" | "renderRejected" | "onSocketClosed">;
  readonly tabLifecycle: Pick<TabLifecycleFeature, "handleSessionStatus" | "refreshLoginMethods">;
  readonly duplicate: Pick<DuplicateFeature, "onDisconnected">;
  readonly failed: Pick<FailedWorkFeature, "onSocketClosed">;
  readonly diagnostics: Pick<DiagnosticsFeature, "failReportInFlight">;
  readonly localStatus: StatusSink;
};
export type ConnectionFeature = {
  openSocket(): void;
  connectionIsLive(): boolean;
  /** The machine is live, or the initial authorized pre-bind boot (an open
   * socket before any view base installs) where the project form and launcher
   * start. Reconnecting and terminal states refuse. */
  connectionIsUsable(): boolean;
  socketOpen(): boolean;
  refreshQueueGating(): void;
  clearProbeFailures(): void;
  applyConnectionGating(state: ReconnectState): void;
};

export function createConnectionFeature(ctx: ConnectionFeatureCtx): ConnectionFeature {
  const {
    root, shell, session, connection, receipts, localDraft, tabLifecycle, duplicate, failed,
    diagnostics, localStatus, show,
  } = ctx;

  // --- Read-only connection gating -----------------
  // Every control that emits a host command; local-only surfaces (drawers, rail
  // resize, search input typing, jump-to-latest, scrolling, selection) stay out.
  const GATED_CONTROL_SELECTOR = [
    "[data-role='composer-btn']",
    "[data-role='composer-attach']",
    "[data-role='interaction-slot'] button",
    "[data-role='interaction-slot'] [role='button']",
    "[data-role='interaction-slot'] input[type='submit']",
    // The pending permission/elicitation cards are placed in the question
    // timeline, not the interaction slot: both containers are gate-listed.
    ".permission-card button",
    ".elicitation-card button",
    ".consent .btn-row button",
    "[data-role='auth-card'] > button",
    "#stop-chat",
    "#stop-decision button",
    "#stopped-work button",
    "#new-conversation",
    "#running-new",
    "[data-role='chat-empty-start']",
    "#duplicate-tab",
    "#attention",
    ".overview-next-input",
    ".card-menu",
    ".card-menu-item",
    ".card-main",
    ".overview-start",
    ".search-result",
    "#pending-requests .pending-request-open",
    // Restore is inert while the connection is not live.
    REJECTED_RESTORE_CONTROL_SELECTOR,
    // The enabled Copy and Review diff controls are command controls too.
    ...CAPTURED_CONTROL_SELECTORS,
    "#launcher-start",
    "#select-project",
    "[data-role='settings-value']",
    "[data-role='settings-row-reset']",
    "[data-role='settings-undo']",
    ".configuration-row button",
    "#configuration-form button",
    "#configuration-removal button",
    ".open-recent",
    ".open-in-new-tab",
    ".forget-project",
  ].join(", ");

  const connectionGating = createConnectionGating({
    root,
    controls: () => Array.from(root.querySelectorAll<HTMLElement>(GATED_CONTROL_SELECTOR)),
    composerInput: () => shell.regions.chatMount.querySelector<HTMLElement>("[data-role='composer-input']"),
  });

  /** The machine is the only connection fact. */
  function connectionIsLive(): boolean {
    return connection.reconnect !== undefined && connection.reconnect.state() === "live";
  }

  /** The send gate for a one-shot read: only an OPEN socket may carry it. */
  function socketOpen(): boolean {
    return connection.socket !== undefined && connection.socket.readyState === WebSocket.OPEN;
  }

  /** Command controls are usable on a live machine, or during the initial
   * authorized pre-bind boot before the first view base installs. */
  function connectionIsUsable(): boolean {
    const machine = connection.reconnect;
    if (machine === undefined) return false;
    const state = machine.state();
    if (state === "live") return true;
    return state === "connecting" && connection.state === "authorized" && socketOpen();
  }

  /** The shared queue's Remove/Clear are inert while the
   * connection is not live; the rows and labels stay visible and focusable. */
  function refreshQueueGating(): void {
    const live = connectionIsLive();
    const controls = Array.from(shell.regions.chatMount.querySelectorAll<HTMLElement>(
      "[data-role='queue-preview'] .queue-remove, [data-role='queue-preview'] .queue-clear, [data-role='queue-preview'] .queue-resume, [data-role='queue-preview'] .queue-discard, [data-role='queue-preview'] .queue-show",
    ));
    for (const control of controls) {
      if (live) control.removeAttribute("aria-disabled");
      else control.setAttribute("aria-disabled", "true");
    }
  }

  /** Consecutive probes that could not reach the server at all; the
   * origin is gone rather than the authorization. An unreachable origin
   * still retries — past this limit the copy just says so. */
  const PROBE_FAILURE_LIMIT = 3;
  /** A probe can hang on a half-open keep-alive connection or a
   *  black-holed route; the hold must not freeze the retry loop that long. A
   *  timeout is inconclusive, exactly like a rejected fetch. */
  const PROBE_TIMEOUT_MS = 3_000;
  /** A failed upgrade (restarted server, rotated cookie) reaches
   * the browser as close code 1006, not 1008. Probe the session once per failed
   * attempt so an auth refusal ends the retry loop instead of `Reconnecting…`
   * forever. The retry is held while the probe is in flight so a newer
   * socket cannot race its answer; an unreachable origin is called out on the
   * status line while the capped backoff keeps retrying — a
   * transient outage never ends the episode. */
  function probeSessionAuth(machine: Reconnect): void {
    machine.holdRetries();
    const seq = ++connection.probeSeq;
    void fetch("/api/session", { cache: "no-store", signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) }).then(async response => {
      if (seq !== connection.probeSeq) return;
      connection.probeFailures = 0;
      if (response.status !== 401 && response.status !== 403) {
        machine.releaseRetries();
        return;
      }
      // The 401 carries the server's current login methods; refresh before
      // `show("unauthorized")` decides which surface to present.
      await tabLifecycle.refreshLoginMethods(response);
      if (seq !== connection.probeSeq) return;
      if (machine.state() !== "reconnecting") {
        machine.releaseRetries();
        return;
      }
      machine.closed(1008);
      show("unauthorized");
    }).catch(() => {
      if (seq !== connection.probeSeq) return;
      connection.probeFailures += 1;
      // Unreachable is not unauthorized. The live view stays mounted and
      // the retries stay unbounded; only the copy reports the missing origin.
      if (connection.probeFailures === PROBE_FAILURE_LIMIT) {
        localStatus.clear(LOCAL_KEYS.reconnecting);
        localStatus.clear(LOCAL_KEYS.connection);
        localStatus.raise("connection.unreachable", { kind: "app" }, undefined, { key: LOCAL_KEYS.unreachable });
      }
      machine.releaseRetries();
    });
  }

  function clearProbeFailures(): void {
    connection.probeFailures = 0;
  }

  /** The first installed base of a (re)connect ends the episode.
   * A dropped or superseded frame never counts as an install. */
  function noteConnectionInstalled(message: Record<string, unknown>): void {
    const type = message.t;
    const view = message.view;
    const installed =
      view === "show-chat" || view === "show-child" || view === "welcome" || view === "consent"
      || type === "stop/stopped" || type === "stop/ended"
      || (type === "snapshot" && message.childId === undefined && message.chatId === session.currentChatId);
    if (!installed) return;
    const wasLive = connectionIsLive();
    receipts.noteInstall();
    connection.reconnect?.installed();
    // The base install starts a new presentation episode. The
    // connection status was cleared above, so a receipt line is the only sentence
    // this task may leave on the bar. A show-chat and its snapshot are one
    // installation, so only the first one after a non-live state counts.
    receipts.beginEpisode(session.currentChatId, wasLive);
    receipts.drainQueued();
    // An install that is not an in-place resume sends no tab/restore, so
    // the gap episode ends here. An in-place resume (a snapshot with no view
    // frame) settles in its tab/restore instead.
    if (!(type === "snapshot" && message.childId === undefined)) localDraft.settleEpisode();
    // The present-first Restore continues only once the
    // host-confirmed root has rendered its composer — the frame is forwarded to
    // the renderer just before this hook, so the draft is already in place.
    const restore = receipts.pendingRestore();
    if (restore !== undefined && restore.chatId === session.currentChatId && receipts.presentedComposer() !== null) {
      receipts.continueRestore(restore.chatId, restore.actionId);
    }
  }

  /** The ordered inbound frame pipeline; the socket hands it every message. */
  const frameRouter = createFrameRouter({ ...ctx, noteConnectionInstalled });

  /** One socket's listeners, re-attached for every reconnect. */
  function openSocket(): void {
    const ws = new WebSocket(`${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}/api/stream`);
    connection.socket = ws;
    // A fresh connection installs its own base before any receipt
    // sentence may be written; a push that arrives early waits for that install.
    receipts.resetForConnection();
    ws.addEventListener("message", event => {
      frameRouter.route(ws, event.data);
    });
    ws.addEventListener("close", event => {
      // A close can land after the click disabled the control but before
      // the report frame arrives; release that in-flight state explicitly.
      diagnostics.failReportInFlight();
      // Release the pending activation and remember the
      // recoveries still in flight for the resumed tail.
      failed.onSocketClosed();
      // A round trip lost with the connection is
      // reported once; the resumed receipt lookup settles it without replay.
      receipts.onSocketClosed();
      // A disconnect settles the Duplicate busy state silently; the
      // inherited disconnected copy is the status.
      duplicate.onDisconnected();
      // A close only feeds the machine. A live view is never
      // replaced by the empty Disconnected surface; auth closes stay terminal.
      const machine = connection.reconnect;
      if (machine === undefined) {
        show(event.code === 1008 ? "unauthorized" : "disconnected");
        return;
      }
      // A stale socket's close never repaints a terminal surface — the
      // probe that just answered 401 already showed `unauthorized` and a later
      // 1006 from socket N+1 must not replace it with `disconnected`.
      const before = machine.state();
      if (before === "offline" || before === "superseded" || before === "stale") return;
      machine.closed(event.code);
      if (event.code === 1008) {
        show("unauthorized");
        return;
      }
      if (machine.state() === "offline") {
        show("disconnected");
        return;
      }
      if (machine.state() === "reconnecting") probeSessionAuth(machine);
    });
  }

  return {
    openSocket,
    connectionIsLive,
    connectionIsUsable,
    socketOpen,
    refreshQueueGating,
    clearProbeFailures,
    applyConnectionGating: state => connectionGating.apply(state),
  };
}
