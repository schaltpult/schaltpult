// The client connection: socket open and listeners, the session auth probe and
// the install hook. The connection record owns the live socket, reconnect
// machine, probe counters and snapshot/strip handoff.

import type { OverviewSnapshot } from "../agentOverview/contract.js";
import type { StatusSink } from "../messages/deliveryMessages.js";
import { createFrameRouter, type FrameRouterCtx } from "./frameRouter.js";
import { LOCAL_KEYS } from "./localMessages.js";
import { SOCKET_OPEN, type ClientHttp, type ClientSocket, type ClientTimers, type OpenClientSocket, type SurfaceState } from "./ports.js";
import type { ReceiptsFeature } from "./receipts.js";
import { AUTH_CLOSE_CODE, type Reconnect } from "./reconnect.js";
import type { LocalDraft } from "./resumeInstall.js";
import type { TabLifecycleFeature } from "./tabLifecycle.js";

/** The client's one connection record: socket, reconnect authority, surface
 * state, probe counters and the snapshot/strip handoff. Every reader and
 * writer goes through this object so moved code never captures a stale value. */
type ConnectionRecord = {
  state: SurfaceState;
  socket: ClientSocket | undefined;
  reconnect: Reconnect | undefined;
  probeSeq: number;
  probeFailures: number;
  pendingStripFocusChatId: string | undefined;
  lastOverviewSnapshot: OverviewSnapshot | undefined;
  /** Set while this client leaves its project for good: the close it asked for
   * ends here and never reconnects. */
  released: (() => void) | undefined;
};

export function createConnectionRecord(): ConnectionRecord {
  return {
    /** The strip hides until the connection is authorized. */
    state: "connecting",
    socket: undefined,
    /** The one reconnect authority for this tab; absent until the
     * initial session check admits the connection. */
    reconnect: undefined,
    /** Only the newest probe may act — a superseded one must never repaint. */
    probeSeq: 0,
    probeFailures: 0,
    /** The strip row whose activation the host has not answered yet;
     * focus moves once, only on that confirmed presentation. */
    pendingStripFocusChatId: undefined,
    /** The last host roots snapshot — the one projection the search,
     * launcher prefill and chat title read (never a second card store). */
    lastOverviewSnapshot: undefined,
    released: undefined,
  };
}

/** The router ctx minus the install hook, which this module owns. */
export type ConnectionCtx = Omit<FrameRouterCtx, "noteConnectionInstalled"> & {
  readonly http: ClientHttp;
  readonly timers: ClientTimers;
  readonly openClientSocket: OpenClientSocket;
  readonly localDraft: Pick<LocalDraft, "settleEpisode">;
  readonly connection: ConnectionRecord;
  readonly receipts: Pick<ReceiptsFeature,
    "resetForConnection" | "noteInstall" | "beginEpisode" | "drainQueued" | "pendingRestore"
    | "continueRestore" | "cancelRestore" | "renderRejected" | "onSocketClosed">;
  /** The presented chat has a composer to restore text into. */
  composerPresented(): boolean;
  readonly tabLifecycle: Pick<TabLifecycleFeature, "handleSessionStatus" | "refreshLoginMethods">;
  /** The socket closed: release requests whose answer died with it. Runs
   * before the receipts settle and before the reconnect machine decides. */
  onSocketClosed(): void;
  /** Runs after the receipts settled, still before the machine decides. */
  onDisconnected?(): void;
  readonly localStatus: StatusSink;
};

export type Connection = {
  openSocket(): void;
  connectionIsLive(): boolean;
  /** The machine is live, or the initial authorized pre-bind boot (an open
   * socket before any view base installs) where the project form and launcher
   * start. Reconnecting and terminal states refuse. */
  connectionIsUsable(): boolean;
  socketOpen(): boolean;
  clearProbeFailures(): void;
  /** Leave the project: the server frees this client's place there, after
   * everything sent before. Resolves when it did, or could not be asked. */
  release(projectId: string): Promise<void>;
  /** The shared base-install step for a host-owned base that is not a frame
   * (the TUI's no-chat overview). */
  noteBaseInstalled(): void;
};

export function createConnection(ctx: ConnectionCtx): Connection {
  const { session, connection, receipts, localDraft, tabLifecycle, localStatus, show } = ctx;

  /** The machine is the only connection fact. */
  function connectionIsLive(): boolean {
    return connection.reconnect !== undefined && connection.reconnect.state() === "live";
  }

  /** The send gate for a one-shot read: only an OPEN socket may carry it. */
  function socketOpen(): boolean {
    return connection.socket !== undefined && connection.socket.readyState === SOCKET_OPEN;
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
    void ctx.http("/api/session", { timeoutMs: PROBE_TIMEOUT_MS }).then(async response => {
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
      machine.closed(AUTH_CLOSE_CODE);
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

  /** The one base-install step: every frame or host-owned base that installs
   * runs this, once per installation. */
  function installBase(settleDraft: boolean, presentsRoot: boolean): void {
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
    if (settleDraft) localDraft.settleEpisode();
    // The present-first Restore continues only once the
    // host-confirmed root has rendered its composer — the frame is forwarded to
    // the renderer just before this hook, so the draft is already in place.
    const restore = receipts.pendingRestore();
    if (restore === undefined) return;
    if (restore.chatId === session.currentChatId) {
      if (ctx.composerPresented()) receipts.continueRestore(restore.chatId, restore.actionId);
      return;
    }
    // Another root was presented: the restore is given up. A welcome leaving
    // no chat presented is not another root.
    if (presentsRoot && session.currentChatId !== undefined) receipts.cancelRestore();
  }

  /** The first installed base of a (re)connect ends the episode.
   * A dropped or superseded frame never counts as an install. */
  function noteConnectionInstalled(message: Record<string, unknown>): void {
    const type = message.t;
    const view = message.view;
    const presentsRoot =
      view === "show-chat" || view === "show-child" || view === "welcome" || view === "consent";
    const installed =
      presentsRoot
      // The stop of a chat that is not displayed installs nothing here.
      || ((type === "stop/stopped" || type === "stop/ended") && session.currentChatId === undefined)
      || (type === "snapshot" && message.childId === undefined && message.chatId === session.currentChatId);
    if (!installed) return;
    installBase(!(type === "snapshot" && message.childId === undefined), presentsRoot);
  }

  /** The ordered inbound frame pipeline; the socket hands it every message. */
  const frameRouter = createFrameRouter({ ...ctx, noteConnectionInstalled });

  /** One socket and its events, opened again for every reconnect. */
  function openSocket(): void {
    // An outstanding selection belonged to the previous connection: never let
    // it reject the new connection's first presentation.
    ctx.navigation.release();
    // Events arrive only after this call returned, so `ws` is always assigned.
    const ws: ClientSocket = ctx.openClientSocket({
      message: data => frameRouter.route(ws, data),
      close: onClose,
    });
    connection.socket = ws;
    // A fresh connection installs its own base before any receipt
    // sentence may be written; a push that arrives early waits for that install.
    receipts.resetForConnection();
  }

  /** An older server does not know the command, and a dead one never answers. */
  const RELEASE_TIMEOUT_MS = 1_000;
  function release(projectId: string): Promise<void> {
    connection.reconnect?.dispose();
    const socket = connection.socket;
    if (socket === undefined || socket.readyState !== SOCKET_OPEN) {
      socket?.close();
      return Promise.resolve();
    }
    return new Promise(resolve => {
      const timeout = ctx.timers.schedule(RELEASE_TIMEOUT_MS, () => { socket.close(); resolve(); });
      connection.released = () => { ctx.timers.cancel(timeout); resolve(); };
      socket.send(JSON.stringify({ command: "tab/release", projectId }));
    });
  }

  function onClose(code: number): void {
    if (connection.released !== undefined) return connection.released();
    ctx.onSocketClosed();
    // A round trip lost with the connection is
    // reported once; the resumed receipt lookup settles it without replay.
    receipts.onSocketClosed();
    ctx.onDisconnected?.();
    // A close only feeds the machine. A live view is never
    // replaced by the empty Disconnected surface; auth closes stay terminal.
    const machine = connection.reconnect;
    if (machine === undefined) {
      show(code === AUTH_CLOSE_CODE ? "unauthorized" : "disconnected");
      return;
    }
    // A stale socket's close never repaints a terminal surface — the
    // probe that just answered 401 already showed `unauthorized` and a later
    // 1006 from socket N+1 must not replace it with `disconnected`.
    const before = machine.state();
    if (before === "offline" || before === "superseded" || before === "stale") return;
    machine.closed(code);
    if (code === AUTH_CLOSE_CODE) {
      show("unauthorized");
      return;
    }
    if (machine.state() === "offline") {
      show("disconnected");
      return;
    }
    if (machine.state() === "reconnecting") probeSessionAuth(machine);
  }

  return {
    openSocket,
    connectionIsLive,
    connectionIsUsable,
    socketOpen,
    clearProbeFailures,
    release,
    noteBaseInstalled: () => installBase(true, false),
  };
}
