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

import { createLocalDraft } from "./resumeInstall.js";
import type { ShellFrameHandler } from "./frameHandler.js";
import { SOCKET_OPEN, type ClientHttp, type ClientResponse, type ClientSocket, type ClientTimers, type KeyValueStore, type SurfaceState } from "./ports.js";
import { parseFragment } from "./cloneBootstrap.js";
import { createReconnect, type ConnectionState, type Reconnect } from "./reconnect.js";
import type { SwitchTarget } from "./switchTarget.js";
import { readResumeToken, writeResumeToken } from "./resumeToken.js";
import { LOCAL_KEYS } from "./localMessages.js";
import { localDeliveryKey, raiseTicketStatus, type StatusSink } from "../messages/deliveryMessages.js";
import type { ChatDisplay } from "./ackGate.js";
import type { ViewSessionState } from "./viewSessionState.js";
import { parseSessionLoginMethods } from "../wire/sessionProbe.js";

/** What the reconnect tick wipes: this tab's own receipt and selection
 * sentences. The unconfirmed-acceptance sentence is the round trip's only
 * verdict, so it survives; host-owned entries (`Sending…`, a stop outcome, the
 * tab handover) and conditions with their own clear are never wiped here. */
const RECONNECT_WIPE_KEYS = [
  LOCAL_KEYS.loading, LOCAL_KEYS.overview, LOCAL_KEYS.projects,
] as const;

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
  clearBootFragment(): void;
  setConnection(state: ConnectionState): void;
  agentManagementOpen(): boolean;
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
  clearStoredChat(): void;
  clearStoredProject(): void;
  postToHost(message: Record<string, unknown>): void;
  applyConnectionGating(state: ConnectionState): void;
  refreshQueueGating(): void;
  refreshFailedGating(): void;
  resetTransientUi(): void;
  /** Reset the consecutive-probe-failure count of the session probe. */
  clearProbeFailures(): void;
  noteReceiptsConnectionState(state: ConnectionState): void;
  filesConnectionRestored(): void;
  showResumeEnded(chatId: string, title: string): void;
  /** Drop the ended root's page-side tool records. */
  forgetChat(chatId: string): void;
  refreshDuplicateButtonState(): void;
  onCloneTicket(ticket: unknown): void;
  onCloneResult(outcome: unknown, reason: unknown): void;
  onCloneExpired(): void;
  renderPendingStrip(): void;
  scheduleAckMeasure(): void;
  applySelectionState(projectId: string, canonicalDir: string): void;
  loadLauncherAgents(projectId: string): Promise<void>;
  renderNoConversationSurface(): void;
  showRefusal(reason: string): void;
  applyConfigurationPreselect(): void;
  refreshConfiguration(): Promise<void>;
  settingsOpen(): boolean;
  requestSettingsRead(): void;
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
  readonly frames: ReadonlyMap<string, ShellFrameHandler>;
  /** A bootstrap token at load means a fresh server start, not a refresh. */
  freshBootstrap(): boolean;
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
  const clearStoredChat = ctx.clearStoredChat;
  const clearStoredProject = ctx.clearStoredProject;
  const postToHost = ctx.postToHost;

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

  /** Adopt the clone ticket's project before any presentation.
   * No restore fetch and no webview/ready — the server already bound this
   * connection and presents the copied chat itself. */
  function adoptClonedProject(projectId: string, canonicalDir: string): void {
    ctx.applySelectionState(projectId, canonicalDir);
    void ctx.loadLauncherAgents(projectId);
  }
  async function loadRestoreDetail(label: string, load: () => Promise<void>): Promise<void> {
    try {
      await load();
    } catch (error) {
      console.warn(`tab restore: ${label} load failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** After authorization, a refresh may re-present the tab's project and chat.
   * The catalog must confirm the stored project before any command names
   * it; then the last chat is restored only when the server still holds it. */
  async function tryRestoreLastChat(): Promise<void> {
    // An explicit ?project= request owns this landing; a stored hint must never
    // restore a different project underneath the user's link.
    if (bootProjectHint !== null) return;
    let projectHint: { projectId?: unknown; canonicalDir?: unknown } | undefined;
    try { projectHint = JSON.parse(sessionStorage.getItem(LAST_PROJECT_KEY) ?? "") as typeof projectHint; } catch { projectHint = undefined; }
    let chatHint: { projectId?: unknown; canonicalDir?: unknown; chatId?: unknown } | undefined;
    try { chatHint = JSON.parse(sessionStorage.getItem(LAST_CHAT_KEY) ?? "") as typeof chatHint; } catch { chatHint = undefined; }
    // The project hint is authoritative; a chat payload carrying a project id is
    // the fallback for tabs written before the project hint existed.
    // A switch of project outranks both: it is where the user wants to be.
    const target = ctx.switchTarget;
    const projectId = target !== undefined ? target.projectId
      : typeof projectHint?.projectId === "string" ? projectHint.projectId
      : typeof chatHint?.projectId === "string" ? chatHint.projectId : undefined;
    if (projectId === undefined) {
      if (chatHint !== undefined) clearStoredChat();
      return;
    }
    const token = readResumeToken(sessionStorage, projectId);
    const chatId = target === undefined && typeof chatHint?.chatId === "string" ? chatHint.chatId : undefined;
    ctx.session.restoring = chatId !== undefined || target?.chatId !== undefined || (target !== undefined && token !== undefined);
    if (ctx.session.restoring) ctx.setDisplay("loading");
    try {
      const response = await ctx.http("/api/projects/open", { method: "POST", json: { projectId } });
      if (!response.ok) {
        ctx.session.restoring = false;
        clearStoredProject();
        clearStoredChat();
        ctx.showRefusal("the previous project is no longer available");
        return;
      }
      const record = await response.json() as { projectId: string; canonicalDir: string };
      // Restore the PROJECT authority, not just the chat hint: every command
      // this tab emits after a reload needs `selection` to carry the projectId.
      // A chat restore keeps its loading surface; an unselected project shows
      // the no-conversation body immediately, before the catalog arrives.
      ctx.applySelectionState(record.projectId, record.canonicalDir);
      if (!ctx.session.restoring) ctx.renderNoConversationSurface();
      await loadRestoreDetail("catalog", () => ctx.loadLauncherAgents(record.projectId));
      ctx.applyConfigurationPreselect();
      if (ctx.agentManagementOpen()) {
        await loadRestoreDetail("configuration", () => ctx.refreshConfiguration());
      }
      if (ctx.settingsOpen()) ctx.requestSettingsRead();
      // The stored token, when present, is the resume authority;
      // restoreChatId stays as the selection fallback for an unknown token. The
      // handshake is sent even without either one: it binds this connection.
      const socket = ctx.socket();
      if (socket && socket.readyState === SOCKET_OPEN) {
        // Do NOT mount the chat shell optimistically: the host confirms a live
        // chat with `view show-chat`. A refused restore falls back to the form.
        const envelope: Record<string, unknown> = { command: "webview/ready", projectId: record.projectId };
        if (chatId !== undefined) envelope.restoreChatId = chatId;
        if (token !== undefined) envelope.resumeToken = token;
        Object.assign(envelope, openFields(record.projectId));
        // A reload is not a request for the project's latest chat — a
        // token-only handshake that resolves fresh restores the launcher.
        envelope.reloadRestore = true;
        socket.send(JSON.stringify(envelope));
        ctx.onAttached?.();
      } else {
        ctx.session.restoring = false;
      }
    } catch {
      ctx.session.restoring = false;
      clearStoredProject();
      clearStoredChat();
      ctx.showRefusal("restore request failed");
    }
  }

  /** The readiness handshake for a tab that is already bound. The
   * stored token names this tab's context; the mounted chat asks the server to
   * install in place instead of re-showing it. */
  function sendReady(ws: ClientSocket): void {
    const selection = ctx.session.selection;
    if (selection.kind !== "present" || ws.readyState !== SOCKET_OPEN) return;
    const envelope: Record<string, unknown> = { command: "webview/ready", projectId: selection.projectId, ...openFields(selection.projectId) };
    const token = readResumeToken(sessionStorage, selection.projectId);
    if (token !== undefined) envelope.resumeToken = token;
    const currentChatId = ctx.session.currentChatId;
    if (ctx.chatMounted() && currentChatId !== undefined) envelope.mountedChatId = currentChatId;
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
      ctx.clearBootFragment();
    } else if (fragment.kind === "invalid-clone") {
      ctx.clearBootFragment();
    }
    // A link that also names a project or chat asks for it.
    freshBootstrap = fragment.kind === "token" && ctx.switchTarget === undefined;
    if (fragment.kind === "token") {
      ctx.clearBootFragment();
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
    const machine = createReconnect({
      connect: ctx.openSocket,
      ports: {
        clock: { now: ctx.timers.now },
        timer: { schedule: ctx.timers.schedule, cancel: ctx.timers.cancel },
      },
      onConnection: state => {
        ctx.setConnection(state);
        ctx.applyConnectionGating(state);
        ctx.refreshQueueGating();
        ctx.refreshFailedGating();
        // The transient local surfaces reset on the way in.
        // From here on, composer edits stay local.
        if (state === "reconnecting") {
          localDraft.connectionLost();
          ctx.resetTransientUi();
          // Receipt/selection text leaves the line immediately, before the
          // 250 ms `Reconnecting…` write. §6.1's unconfirmed-acceptance sentence
          // is not receipt text — it is the round trip's only verdict, so it
          // survives this tick.
          for (const key of RECONNECT_WIPE_KEYS) localStatus.clear(key);
          localStatus.clear(LOCAL_KEYS.duplicate);
          const currentChatId = ctx.session.currentChatId;
          if (currentChatId !== undefined) {
            localStatus.clear(localDeliveryKey(currentChatId));
          }
        }
        // A live connection shares edits again; a latch left set would
        // make every later edit look unshared and let a single resync wipe the
        // host draft.
        if (state === "live") {
          localDraft.connectionRestored();
          ctx.filesConnectionRestored();
          // A working socket is proof of reachability.
          ctx.clearProbeFailures();
          // The unreachable copy only lives while the origin is unreachable.
          localStatus.clear(LOCAL_KEYS.unreachable);
        }
        // A Restore cannot finish while the connection is not
        // live; the row goes back to a plain row and stays in the slot.
        ctx.noteReceiptsConnectionState(state);
        // The Duplicate control owns its own aria-disabled; recompute it after
        // the gating restored the attributes it added.
        ctx.refreshDuplicateButtonState();
        ctx.renderPendingStrip();
        ctx.scheduleAckMeasure();
      },
      // The machine owns only its own `Reconnecting…` line.
      // A silent clear must never wipe a sentence another writer (the evicted
      // notice, a receipt) put on the status line in the same install task.
      onStatus: text => {
        if (text === "") {
          localStatus.clear(LOCAL_KEYS.reconnecting);
          return;
        }
        localStatus.clear(LOCAL_KEYS.connection);
        localStatus.clear(LOCAL_KEYS.unreachable);
        localStatus.raise("connection.reconnecting", { kind: "app" }, undefined, { key: LOCAL_KEYS.reconnecting });
      },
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
      raiseTicketStatus(localStatus, LOCAL_KEYS.clone, "clone.used");
      return true;
    }
    // A reconnect already owns a project — resume its tab
    // context instead of re-opening the catalog hint.
    if (ctx.session.selection.kind === "present") {
      sendReady(ws);
      return true;
    }
    // A fresh bootstrap token alone never auto-opens; the recents surface
    // highlights the durable hint and reopening stays explicit. An
    // explicit ?project= request lands on its own open action instead.
    if (!freshBootstrap && bootProjectHint === null) void tryRestoreLastChat();
    return true;
  }

  // The typed handover. Terminal: the machine stops retrying, every
  // control goes inert, and the last facts stay.
  function handleSuperseded(_frame: Record<string, unknown>): void {
    ctx.reconnect()?.superseded();
    // The host raises the handover sentence through its center (4C).
  }
  // The silent resync had no fresh snapshot pair to
  // give. The last view stays read-only; a page reload is the only
  // recovery and no user action is ever replayed.
  function handleResyncFailed(_frame: Record<string, unknown>): void {
    ctx.reconnect()?.stale();
    // The host raises the stale sentence through its center (4C).
  }
  // Every resume reply is authoritative for this
  // tab's storage — a native Duplicate receives a new token here and
  // overwrites the copied one.
  function handleResume(frame: Record<string, unknown>): void {
    const token = frame.token;
    resumed = frame.status === "resumed";
    const selection = ctx.session.selection;
    if (typeof token === "string" && selection.kind === "present") {
      writeResumeToken(sessionStorage, selection.projectId, token);
    }
    // A fresh context (evicted/unknown/duplicate) sends no
    // tab/restore for this episode, so the offline gap buffer can never
    // be reconciled — drop it instead of resurrecting it on a resync.
    if (frame.status !== "resumed") localDraft.clear();
    // An LRU-evicted context returns fresh; the host says so once (4C).
  }
  // The clone lifecycle is shell-owned. None of these
  // frames mounts the chat, restores a hint or changes the source's
  // selection; the duplicate controller writes the exact copy.
  function handleCloned(frame: Record<string, unknown>): void {
    const projectId = frame.projectId;
    const canonicalDir = frame.canonicalDir;
    if (typeof projectId === "string" && projectId.length > 0 && typeof canonicalDir === "string") {
      adoptClonedProject(projectId, canonicalDir);
    }
  }
  // The resumed install's own draft. Text composed while
  // the socket was down is newer than the host's copy and is re-sent as
  // one `chat/draft`; the renderer's composer already shows it.
  function handleRestore(frame: Record<string, unknown>): void {
    const chatId = frame.chatId;
    const draft = frame.draft;
    if (typeof chatId === "string") {
      const local = localDraft.reconcile(chatId, typeof draft === "string" ? { draft } : {});
      if (local.kind === "keep-local") postToHost({ command: "chat/draft", chatId, text: local.text });
      else if (typeof draft === "string") {
        // A confirmed new chat (and a resume) carries its draft in
        // the restore tail; the mount mirrors the host's committed text.
        ctx.noteDraft(chatId, draft);
        ctx.applyRestoredDraft();
      }
    }
    // Tab/restore is the last frame of an in-place resume install,
    // so the episode's gap buffers are settled once it has been consumed.
    localDraft.settleEpisode();
  }
  function handleCloneRefused(frame: Record<string, unknown>): void {
    // Stay at the no-project state: nothing was copied and nothing binds.
    show("authorized");
    const reason = frame.reason;
    raiseTicketStatus(localStatus, LOCAL_KEYS.clone, reason === "expired" ? "clone.expired" : "clone.used");
  }
  // The selected root ended while this tab was away.
  // The inherited stop/stopped tail follows; this names the surface.
  function handleEnded(frame: Record<string, unknown>): void {
    const chatId = frame.chatId;
    const title = frame.title;
    if (typeof chatId === "string" && chatId.length > 0) ctx.forgetChat(chatId);
    if (typeof chatId === "string" && typeof title === "string") ctx.showResumeEnded(chatId, title);
  }
  function handleCloneTicket(frame: Record<string, unknown>): void {
    ctx.onCloneTicket(frame.ticket);
  }
  function handleCloneResult(frame: Record<string, unknown>): void {
    ctx.onCloneResult(frame.outcome, frame.reason);
  }
  function handleCloneExpired(_frame: Record<string, unknown>): void {
    ctx.onCloneExpired();
  }

  const first = (handle: (frame: Record<string, unknown>) => void): ShellFrameHandler => ({ stage: "first", handle });
  const frames: ReadonlyMap<string, ShellFrameHandler> = new Map<string, ShellFrameHandler>([
    ["tab/superseded", first(handleSuperseded)],
    ["resync-failed", first(handleResyncFailed)],
    ["tab/resume", first(handleResume)],
    ["tab/cloned", first(handleCloned)],
    ["tab/restore", first(handleRestore)],
    ["tab/clone-refused", first(handleCloneRefused)],
    ["tab/ended", first(handleEnded)],
    ["tab/clone-ticket", first(handleCloneTicket)],
    ["tab/clone-result", first(handleCloneResult)],
    ["tab/clone-expired", first(handleCloneExpired)],
  ]);

  return {
    start,
    refreshLoginMethods,
    canPasswordLogin: () => passwordLoginAvailable,
    startAuthorized,
    handleSessionStatus,
    frames,
    freshBootstrap: () => freshBootstrap,
    ownTabId: () => ownTabId,
    resumed: () => resumed,
  };
}
