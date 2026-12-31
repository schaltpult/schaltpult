// N-7: the tab lifecycle out of main.ts: boot (`start`), the refresh restore
// (`tryRestoreLastChat`), the clone-ticket and resume state, the authorized
// `session/status` handshake and the `tab/*` lifecycle frames. The moved
// bodies are the pre-move text; only module-scope reads became `ctx.*`.
//
// Frame order: these frames ran before every other branch of the socket's
// message chain (before the host message feed, `interactions` noting and the
// shell handlers). They are therefore registered with stage "first", a third
// stage next to "early" and "late", and main consults the registry for it at
// the position the inline branches used to occupy.
//
// Pure hint parsing and the ready envelope live in restoreHints.ts, the
// reconnect machine construction in reconnectHost.ts and the tab frames in
// tabFrames.ts.

import type { ClientCommand } from "../wire/clientCommands.js";
import { createLocalDraft } from "./resumeInstall.js";
import type { ShellFrames } from "./frameHandler.js";
import { SOCKET_OPEN, type ClientHttp, type ClientResponse, type ClientSocket, type ClientTimers, type KeyValueStore, type SurfaceState } from "./ports.js";
import { parseFragment } from "./cloneBootstrap.js";
import type { ConnectionState, Reconnect } from "./reconnect.js";
import type { SwitchTarget } from "./switchTarget.js";
import { LOCAL_KEYS } from "./localMessages.js";
import { raiseTicketStatus, type StatusSink } from "../messages/deliveryMessages.js";
import type { ChatDisplay } from "./ackGate.js";
import type { ViewSessionState } from "./viewSessionState.js";
import { parseSessionLoginMethods } from "../wire/sessionProbe.js";
import { errorMessage } from "../util/errorMessage.js";
import { readResumeToken } from "./resumeToken.js";
import { readyEnvelope, resolveRestoreHints } from "./restoreHints.js";
import { createReconnectHost } from "./reconnectHost.js";
import { createTabFrames } from "./tabFrames.js";

/** Reassigned shell state is read through functions so the call site sees the
 * live value. `restoring` and `reconnect` stay owned by main (its notice and
 * view branches read them) and are reached through accessors. */
export type TabLifecycleFeatureCtx = {
  readonly http: ClientHttp;
  readonly timers: ClientTimers;
  readonly sessionStorage: KeyValueStore;
  /** What this client was opened with: a one-time login token, a clone ticket
   * or nothing. Read once, at `start()`. */
  bootFragment(): string;
  /** Remove a consumed fragment from everything the user can copy or see. */
  clearBootFragment?(): void;
  setConnection(state: ConnectionState): void;
  agentManagementOpen?(): boolean;
  /** The browser's own keyed messages (4C). */
  readonly localStatus: StatusSink;
  readonly localDraft: ReturnType<typeof createLocalDraft>;
  /** The request this document was opened with (`?project=`). */
  readonly bootProjectHint: string | null;
  /** A connection is authorized; `features` is what its server offers. */
  onAuthorized?(ws: ClientSocket, features: readonly string[]): void;
  /** The server got the handshake that binds this connection to the project:
   * commands about the project count from here on, and not earlier. */
  onAttached?(): void;
  /** What the app before this one knew; asked again only when the server refuses. */
  readonly passwordLogin?: boolean;
  /** Where a switch of project sent this document. */
  readonly switchTarget?: SwitchTarget;
  readonly lastChatKey: string;
  readonly lastProjectKey: string;
  readonly session: Pick<ViewSessionState, "selection" | "currentChatId" | "restoring">;
  socket(): ClientSocket | undefined;
  reconnect(): Reconnect | undefined;
  setReconnect(machine: Reconnect): void;
  /** True while the shared chat renderer is mounted. */
  chatMounted(): boolean;
  show(state: SurfaceState): void;
  openSocket(): void;
  setDisplay(state: ChatDisplay): void;
  clearStoredChat?(): void;
  clearStoredProject?(): void;
  postToHost(message: ClientCommand): void;
  applyConnectionGating?(state: ConnectionState): void;
  refreshFailedGating?(): void;
  resetTransientUi?(): void;
  /** Reset the consecutive-probe-failure count of the session probe. */
  clearProbeFailures(): void;
  noteReceiptsConnectionState(state: ConnectionState): void;
  filesConnectionRestored?(): void;
  showResumeEnded(chatId: string, title: string): void;
  /** Drop the ended root's page-side tool records. */
  forgetChat?(chatId: string): void;
  refreshDuplicateButtonState?(): void;
  onCloneTicket?(ticket: string): void;
  onCloneResult?(outcome: "cloned" | "failed", reason: string | undefined): void;
  onCloneExpired?(): void;
  renderPendingStrip?(): void;
  scheduleAckMeasure(): void;
  applySelectionState?(projectId: string, canonicalDir: string): void;
  loadLauncherAgents?(projectId: string): Promise<void>;
  renderNoConversationSurface?(): void;
  /** Neither the address nor this client says where to go. */
  openLastProject?(): void;
  showRefusal?(reason: string): void;
  applyConfigurationPreselect?(): void;
  refreshConfiguration?(): Promise<void>;
  settingsOpen?(): boolean;
  requestSettingsRead?(): void;
  noteDraft(chatId: string, draft: string): void;
  applyRestoredDraft(): void;
};

export type TabLifecycleFeature = {
  start(): Promise<void>;
  /** Cache `loginMethods` from a `GET /api/session` response; never throws. */
  refreshLoginMethods(response: ClientResponse): Promise<void>;
  /** Whether the server advertised password sign-in for this tab. */
  canPasswordLogin(): boolean;
  /** The post-auth boot: create (or replace) the reconnect machine and start it. */
  startAuthorized(): void;
  /** The authorized `session/status` handshake; true when the frame was it. */
  handleSessionStatus(ws: ClientSocket, data: object): boolean;
  readonly frames: ShellFrames;
  /** This connection's own tabId, advertised in its `session/status` frame. */
  ownTabId(): string | undefined;
  /** The server still had what this client left in the project. */
  resumed(): boolean;
};

export function createTabLifecycleFeature(ctx: TabLifecycleFeatureCtx): TabLifecycleFeature {
  const sessionStorage = ctx.sessionStorage;
  const localStatus = ctx.localStatus;
  const localDraft = ctx.localDraft;
  const bootProjectHint = ctx.bootProjectHint;
  const LAST_CHAT_KEY = ctx.lastChatKey;
  const LAST_PROJECT_KEY = ctx.lastProjectKey;
  const show = ctx.show;
  const clearStoredChat = ctx.clearStoredChat ?? (() => {});
  const clearStoredProject = ctx.clearStoredProject ?? (() => {});
  const agentManagementOpen = ctx.agentManagementOpen ?? (() => false);
  const settingsOpen = ctx.settingsOpen ?? (() => false);

  /** A bootstrap token at load means a fresh server start, not a refresh. */
  let freshBootstrap = false;
  /** This connection's own tabId, advertised in its `session/status` frame. */
  let ownTabId: string | undefined;
  let resumed = false;
  /** Names the chat to show once; later connections go on with the mounted one. */
  let openNext = ctx.switchTarget;
  function openFields(projectId: string): Record<string, unknown> {
    const target = openNext;
    openNext = undefined;
    if (target?.projectId !== projectId || target.chatId === undefined) return {};
    return { openChatId: target.chatId, ...(target.childId === undefined ? {} : { openChildId: target.childId }) };
  }
  /** The initial document's fragment and clone ticket. A reconnect is
   * the same document and must never replay either. */
  let bootFragment: ReturnType<typeof parseFragment> = { kind: "none" };
  let pendingCloneTicket: string | undefined;
  /** Server capability from `GET /api/session`; false until advertised. */
  let passwordLoginAvailable = ctx.passwordLogin === true;

  async function refreshLoginMethods(response: ClientResponse): Promise<void> {
    try {
      const data: unknown = await response.json();
      const methods = parseSessionLoginMethods(data);
      if (methods !== undefined) passwordLoginAvailable = methods.includes("password");
    } catch {
      /* not a JSON body: keep the cached capability */
    }
  }

  async function loadRestoreDetail(label: string, load: () => Promise<void> | void): Promise<void> {
    try {
      await load();
    } catch (error) {
      console.warn(`tab restore: ${label} load failed: ${errorMessage(error)}`);
    }
  }

  /** After authorization, a refresh may re-present the tab's project and chat.
   * The catalog must confirm the stored project before any command names
   * it; then the last chat is restored only when the server still holds it. */
  async function tryRestoreLastChat(): Promise<void> {
    // An explicit ?project= request owns this landing; a stored hint must never
    // restore a different project underneath the user's link.
    if (bootProjectHint !== null) return;
    const hints = resolveRestoreHints({
      sessionStorage,
      lastProjectKey: LAST_PROJECT_KEY,
      lastChatKey: LAST_CHAT_KEY,
      switchTarget: ctx.switchTarget,
    });
    const target = ctx.switchTarget;
    const projectId = hints.projectId;
    const token = hints.token;
    const chatId = hints.chatId;
    if (projectId === undefined) {
      if (hints.hadChatHint) clearStoredChat();
      ctx.openLastProject?.();
      return;
    }
    ctx.session.restoring = chatId !== undefined || target?.chatId !== undefined || (target !== undefined && token !== undefined);
    if (ctx.session.restoring) ctx.setDisplay("loading");
    try {
      const response = await ctx.http("/api/projects/open", { method: "POST", json: { projectId } });
      if (!response.ok) {
        ctx.session.restoring = false;
        // Any other failure can be over at the next page load.
        const unknown = response.status === 404;
        if (unknown) {
          clearStoredProject();
          clearStoredChat();
        }
        ctx.showRefusal?.(unknown ? "the previous project is no longer available" : "the previous project could not be opened");
        return;
      }
      const record = await response.json() as { projectId: string; canonicalDir: string };
      // Restore the PROJECT authority, not just the chat hint: every command
      // this tab emits after a reload needs `selection` to carry the projectId.
      // A chat restore keeps its loading surface; an unselected project shows
      // the no-conversation body immediately, before the catalog arrives.
      ctx.applySelectionState?.(record.projectId, record.canonicalDir);
      if (!ctx.session.restoring) ctx.renderNoConversationSurface?.();
      await loadRestoreDetail("catalog", () => ctx.loadLauncherAgents?.(record.projectId));
      ctx.applyConfigurationPreselect?.();
      if (agentManagementOpen()) {
        await loadRestoreDetail("configuration", () => ctx.refreshConfiguration?.());
      }
      if (settingsOpen()) ctx.requestSettingsRead?.();
      // The stored token, when present, is the resume authority;
      // restoreChatId stays as the selection fallback for an unknown token. The
      // handshake is sent even without either one: it binds this connection.
      const socket = ctx.socket();
      if (socket && socket.readyState === SOCKET_OPEN) {
        // Do NOT mount the chat shell optimistically: the host confirms a live
        // chat with `view show-chat`. A refused restore falls back to the form.
        // A reload is not a request for the project's latest chat — a
        // token-only handshake that resolves fresh restores the launcher.
        const envelope = readyEnvelope(record.projectId, {
          ...(chatId !== undefined ? { restoreChatId: chatId } : {}),
          ...(token !== undefined ? { resumeToken: token } : {}),
          open: openFields(record.projectId),
          reloadRestore: true,
        });
        socket.send(JSON.stringify(envelope));
        ctx.onAttached?.();
      } else {
        ctx.session.restoring = false;
      }
    } catch {
      ctx.session.restoring = false;
      ctx.showRefusal?.("restore request failed");
    }
  }

  /** The readiness handshake for a tab that is already bound. The
   * stored token names this tab's context; the mounted chat asks the server to
   * install in place instead of re-showing it. */
  function sendReady(ws: ClientSocket): void {
    const selection = ctx.session.selection;
    if (selection.kind !== "present" || ws.readyState !== SOCKET_OPEN) return;
    const token = readResumeToken(sessionStorage, selection.projectId);
    const currentChatId = ctx.session.currentChatId;
    const envelope = readyEnvelope(selection.projectId, {
      open: openFields(selection.projectId),
      ...(token !== undefined ? { resumeToken: token } : {}),
      ...(ctx.chatMounted() && currentChatId !== undefined ? { mountedChatId: currentChatId } : {}),
    });
    ws.send(JSON.stringify(envelope));
    ctx.onAttached?.();
  }

  async function start() {
    show("connecting");
    // Classify the fragment before any network call. A
    // clone ticket is never a bootstrap credential: it is withheld from
    // /api/session and stripped from the URL and history first.
    const fragment = parseFragment(ctx.bootFragment());
    bootFragment = fragment;
    if (fragment.kind === "clone") {
      pendingCloneTicket = fragment.ticket;
      ctx.clearBootFragment?.();
    } else if (fragment.kind === "invalid-clone") {
      ctx.clearBootFragment?.();
    }
    // A link that also names a project or chat asks for it.
    freshBootstrap = fragment.kind === "token" && ctx.switchTarget === undefined;
    if (fragment.kind === "token") {
      ctx.clearBootFragment?.();
      await ctx.http("/api/session", { method: "POST", json: { token: fragment.token } });
      // A stale/redeemed fragment (second tab, old bookmark) is not a failure
      // while a live session cookie may exist — fall through to the cookie check.
    }
    const response = await ctx.http("/api/session");
    await refreshLoginMethods(response);
    if (!response.ok) { show("unauthorized"); return; }
    startAuthorized();
  }

  function startAuthorized(): void {
    ctx.reconnect()?.dispose();
    // The machine owns every retry; a close feeds it, never the
    // inherited Disconnected surface after a live view.
    const machine = createReconnectHost({
      timers: ctx.timers,
      openSocket: ctx.openSocket,
      setConnection: (state) => ctx.setConnection(state),
      ...(ctx.applyConnectionGating === undefined ? {} : { applyConnectionGating: (state: ConnectionState) => ctx.applyConnectionGating?.(state) }),
      ...(ctx.refreshFailedGating === undefined ? {} : { refreshFailedGating: () => ctx.refreshFailedGating?.() }),
      ...(ctx.resetTransientUi === undefined ? {} : { resetTransientUi: () => ctx.resetTransientUi?.() }),
      session: ctx.session,
      localStatus,
      localDraft,
      ...(ctx.filesConnectionRestored === undefined ? {} : { filesConnectionRestored: () => ctx.filesConnectionRestored?.() }),
      clearProbeFailures: () => ctx.clearProbeFailures(),
      noteReceiptsConnectionState: (state) => ctx.noteReceiptsConnectionState(state),
      ...(ctx.refreshDuplicateButtonState === undefined ? {} : { refreshDuplicateButtonState: () => ctx.refreshDuplicateButtonState?.() }),
      ...(ctx.renderPendingStrip === undefined ? {} : { renderPendingStrip: () => ctx.renderPendingStrip?.() }),
      scheduleAckMeasure: () => ctx.scheduleAckMeasure(),
    });
    ctx.setReconnect(machine);
    machine.start();
  }

  /** The first branch of the socket's message chain, before it decodes any
   * frame. Consumed whole: every path ends the message. */
  function handleSessionStatus(ws: ClientSocket, data: object): boolean {
    if (!("type" in data && data.type === "session/status" && "status" in data && data.status === "authorized")) return false;
    // This connection's identity, carried by the pagehide beacon so a
    // late beacon never marks a context a newer owner holds.
    const tabId = "tabId" in data ? data.tabId : undefined;
    ownTabId = typeof tabId === "string" && tabId.length > 0 ? tabId : undefined;
    show("authorized");
    const features: unknown = "features" in data ? data.features : undefined;
    ctx.onAuthorized?.(ws, Array.isArray(features) ? features.filter((name): name is string => typeof name === "string") : []);
    // A clone tab presents its one-use ticket as the first
    // authoritative command and never restores a stored hint.
    if (pendingCloneTicket !== undefined) {
      const ticket = pendingCloneTicket;
      pendingCloneTicket = undefined;
      if (ws.readyState === SOCKET_OPEN) ws.send(JSON.stringify({ command: "tab/clone", ticket }));
      return true;
    }
    // Only until the tab owns a project: a later reconnect must resume it.
    if (bootFragment.kind === "invalid-clone" && ctx.session.selection.kind !== "present") {
      raiseTicketStatusForCloneUsed();
      return true;
    }
    // A reconnect already owns a project — resume its tab
    // context instead of re-opening the catalog hint.
    if (ctx.session.selection.kind === "present") {
      sendReady(ws);
      return true;
    }
    // An explicit ?project= request lands on its own open action. A fresh
    // bootstrap token means a new server, which knows nothing of the stored
    // place: like a new tab, it goes to the project opened last.
    if (bootProjectHint !== null) return true;
    if (freshBootstrap) ctx.openLastProject?.();
    else void tryRestoreLastChat();
    return true;
  }

  function raiseTicketStatusForCloneUsed(): void {
    raiseTicketStatus(localStatus, LOCAL_KEYS.clone, "clone.used");
  }

  const frames = createTabFrames({
    reconnect: () => ctx.reconnect(),
    setResumed: (value) => { resumed = value; },
    session: ctx.session,
    sessionStorage,
    localDraft,
    localStatus,
    show: (state) => ctx.show(state),
    postToHost: (message) => ctx.postToHost(message),
    ...(ctx.applySelectionState === undefined ? {} : { applySelectionState: (projectId: string, canonicalDir: string) => ctx.applySelectionState?.(projectId, canonicalDir) }),
    ...(ctx.loadLauncherAgents === undefined ? {} : { loadLauncherAgents: (projectId: string) => ctx.loadLauncherAgents!(projectId) }),
    noteDraft: (chatId, draft) => ctx.noteDraft(chatId, draft),
    applyRestoredDraft: () => ctx.applyRestoredDraft(),
    ...(ctx.forgetChat === undefined ? {} : { forgetChat: (chatId: string) => ctx.forgetChat?.(chatId) }),
    showResumeEnded: (chatId, title) => ctx.showResumeEnded(chatId, title),
    ...(ctx.onCloneTicket === undefined ? {} : { onCloneTicket: (ticket: string) => ctx.onCloneTicket?.(ticket) }),
    ...(ctx.onCloneResult === undefined ? {} : { onCloneResult: (outcome, reason) => ctx.onCloneResult?.(outcome, reason) }),
    ...(ctx.onCloneExpired === undefined ? {} : { onCloneExpired: () => ctx.onCloneExpired?.() }),
  });

  return {
    start,
    refreshLoginMethods,
    canPasswordLogin: () => passwordLoginAvailable,
    startAuthorized,
    handleSessionStatus,
    frames,
    ownTabId: () => ownTabId,
    resumed: () => resumed,
  };
}
