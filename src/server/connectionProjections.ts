// The per-connection read projections and posters out of attachView. One
// explicit ctx carries the connection facts they read and write; the shared
// connection state stays in `ConnectionState` (`ctx.conn`).

import type { ServerFrame } from "../wire/standaloneFrames.js";
import { agentDisplayName, hiddenOptionsForAgent } from "../discovery/catalog.js";
import {
  accountFactsOf,
  forkFactOf,
  sessionMetaFactsOf,
  sessionMetaFrame,
  type SessionMetaFacts,
} from "../presentation/chatSemantics.js";
import { recoveryFrame, restartFrame } from "../presentation/recoveryFrames.js";
import { backgroundFactOf } from "../presentation/backgroundText.js";
import { projectPanelHostState, rowChildIdsByChat } from "../application/panelHostState.js";
import { idleGroupIdsOf, projectChildRows } from "../agentOverview/childRows.js";
import { flattenSubagentRows } from "../agentOverview/treeProjection.js";
import { shortCwd } from "../sessionTree/model.js";
import { recoveryKindOf } from "../host/recoveryProjection.js";
import { newSessionChatIdOf } from "./confirmationState.js";
import { pendingStopChatIdOf } from "./stopFlowState.js";
import type { SlashCommandView, SessionOptionsView } from "../domain/acpProjection.js";
import type { PanelHostState } from "../wire/intentValidator.js";
import type { ChatHeaderView, HostMessage } from "../wire/protocol.js";
import type { ChildRowSummary } from "../agentOverview/contract.js";
import type { ChatRegistryEntry } from "../chat/chatRegistry.js";
import type { ChatApplication } from "../application/chatApplication.js";
import type { createConversationRecovery } from "../host/conversationRecovery.js";
import type { createExpansionState, createIdleGroupExpansionState } from "../agentOverview/expansion.js";
import type { ViewChannelDeps } from "./channelDeps.js";
import type { ConnectionState } from "./connectionState.js";
import type { ConnectionAccess } from "./connectionAccess.js";
import type { ProjectRuntime } from "./projectTypes.js";
import type { ConsentPending } from "./handlers/launchConsent.js";

export type ServerSessionMetaFacts = SessionMetaFacts & { modelFavorites: Record<string, readonly string[]> };

type ConnectionProjectionsCtx = {
  readonly conn: ConnectionState;
  readonly deps: Pick<ViewChannelDeps, "projects" | "catalogFor" | "modelFavorites" | "messages">;
  readonly tabId: string;
  readonly loadOverlays: Map<string, string>;
  readonly childExpansion: ReturnType<typeof createExpansionState>;
  readonly idleGroupExpansion: ReturnType<typeof createIdleGroupExpansionState>;
  readonly hadBackground: Set<string>;
  readonly recoveryCtl: ReturnType<typeof createConversationRecovery>;
  consentPending(): ConsentPending | undefined;
  post(message: HostMessage): void;
  send(message: ServerFrame): void;
} & Pick<ConnectionAccess, "pendingRuntime" | "entryOf">;

export function createConnectionProjections(ctx: ConnectionProjectionsCtx) {
  const {
    conn, deps, tabId, loadOverlays, childExpansion, idleGroupExpansion, hadBackground,
    recoveryCtl, consentPending, post, send, pendingRuntime, entryOf,
  } = ctx;

  /** One chat's stored favorite set, keyed by the registry's
   * persisted project/agent identity — never by the client envelope. The whole
   * stored set is projected: the shared picker intersects advertised values. */
  function favoritesFor(runtime: ProjectRuntime, entry: ChatRegistryEntry): Record<string, readonly string[]> {
    return deps.modelFavorites === undefined ? {} : deps.modelFavorites.forAgent(runtime.projectId, entry.agentName);
  }

  /** One chat's session-meta facts; the show-chat tail and the session-meta
   * frame both read this one object. */
  function sessionMetaFacts(
    runtime: ProjectRuntime | undefined,
    chatId: string,
    entry: ChatRegistryEntry | undefined,
  ): ServerSessionMetaFacts {
    return {
      ...sessionMetaFactsOf(
        entry?.chat,
        conn.rootsPresentation?.titleOf(chatId) ?? "",
        headerOf(chatId),
        cachedOptionsFor(runtime, chatId),
        cachedCommandsFor(runtime, chatId),
        hiddenOptionsOf(runtime, chatId),
      ),
      modelFavorites: entry === undefined || runtime === undefined ? {} : favoritesFor(runtime, entry),
    };
  }

  /** The session-meta frame of one chat, from the same facts show-chat carries. */
  function sessionMetaOf(
    runtime: ProjectRuntime | undefined,
    chatId: string,
    application: ChatApplication | undefined = runtime?.application(),
  ) {
    const entry = application?.registry.get(chatId);
    return sessionMetaFrame(chatId, sessionMetaFacts(runtime, chatId, entry));
  }

  /** Parity with the native panel: a provisional chat pre-fills from
   * this project's per-agent options document; a captured view always wins. */
  function cachedOptionsFor(runtime: ProjectRuntime | undefined, chatId: string): SessionOptionsView | undefined {
    return cachedFor(runtime, chatId, stores => stores.options);
  }

  /** The chat agent's configured hidden session-option ids (display-only filter). */
  function hiddenOptionsOf(runtime: ProjectRuntime | undefined, chatId: string): readonly string[] | undefined {
    const agentName = runtime?.application()?.registry.get(chatId)?.agentName;
    return hiddenOptionsForAgent(runtime?.catalog() ?? [], agentName);
  }

  /** Seed a provisional chat's slash completion from
   * this project's per-agent command cache; live updates replace the seed. */
  function cachedCommandsFor(runtime: ProjectRuntime | undefined, chatId: string): SlashCommandView[] | undefined {
    return cachedFor(runtime, chatId, stores => stores.commands);
  }

  /** Shared body of both cache seeds: read the caller's per-agent cache by the
   * live registry entry's agent name. */
  function cachedFor<T>(
    runtime: ProjectRuntime | undefined,
    chatId: string,
    cacheOf: (stores: ReturnType<ProjectRuntime["stores"]>) => { get(agentName: string): T | undefined },
  ): T | undefined {
    if (runtime === undefined) return undefined;
    const entry = runtime.application()?.registry.get(chatId);
    return entry === undefined ? undefined : cacheOf(runtime.stores()).get(entry.agentName);
  }

  function postWelcome(): void {
    if (conn.lease !== "active") return;
    // Resolved live for this connection's bound project at call time.
    const entries = deps.catalogFor(conn.boundProjectId);
    send({ t: "view", view: "welcome", catalog: entries.map(e => ({ name: e.name, displayName: e.agentDefinition.displayName ?? e.name })) });
  }

  /** This connection's child rows for one root, projected from
   * the live tree with this connection's expansion and displayed child. */
  function childRowsOf(
    chatId: string,
    unreadOf?: (childId: string) => boolean,
  ): readonly ChildRowSummary[] {
    const entry = entryOf(chatId);
    if (entry === undefined) return [];
    const collapsed = new Set(childExpansion.collapsedOf(chatId));
    return projectChildRows({
      view: entry.chat.subagentTree(),
      collapsed,
      isIdleGroupExpanded: parentKey => idleGroupExpansion.isExpanded(chatId, parentKey),
      ...(conn.displayedChild?.chatId === chatId ? { selectedChildId: conn.displayedChild.childId } : {}),
      ...(unreadOf !== undefined ? { unreadOf } : {}),
    });
  }

  /** Announced real child ids per live root of a
   * project — the shared validator's membership gate. The
   * host-minted `ig:` group ids ride the same gate so toggle-idle-group can be
   * authorized; only that dispatch accepts them. */
  function childIdsByChatOf(projectId: string): Record<string, readonly string[]> {
    const application = deps.projects.get(projectId)?.application();
    if (application === undefined) return {};
    return Object.fromEntries(application.registry.all().map(entry => {
      const tree = entry.chat.subagentTree();
      if (tree === undefined) return [entry.chatId, []];
      const rows = flattenSubagentRows(tree);
      return [entry.chatId, [...rows.map(row => row.childId), ...idleGroupIdsOf(tree)]];
    }));
  }

  /** The armed Restart confirmation projection. Identity
   * only — the renderer supplies wording from these fields. */
  function postRestart(chatId: string): void {
    const entry = entryOf(chatId);
    post(restartFrame({
      chatId,
      agentName: entry?.agentName ?? "",
      agentDisplayName: entry === undefined ? "" : agentDisplayName(deps.catalogFor(pendingRuntime()?.projectId), entry.agentName),
      cwd: entry?.cwd ?? "",
      confirmRestart: recoveryCtl.pendingRestart()?.chatId === chatId,
    }));
  }

  /** The live recovery card projection ("none" dismisses). */
  function postRecovery(chatId: string): void {
    const entry = entryOf(chatId);
    const kind = recoveryKindOf(entry?.chat.state().binding);
    post(recoveryFrame({
      chatId,
      kind,
      agentName: entry?.agentName ?? "",
      agentDisplayName: entry === undefined ? "" : agentDisplayName(deps.catalogFor(pendingRuntime()?.projectId), entry.agentName),
      cwd: entry?.cwd ?? "",
      confirmNewSession: kind !== "none" && newSessionChatIdOf(conn.recoveryConfirmations) === chatId,
    }));
  }

  /** The state every command is validated against: this connection's facts, projected once by the shared function. */
  function hostState(): PanelHostState {
    const runtime = pendingRuntime();
    const application = runtime?.application();
    // The chat the visible view addresses; the browser derives it per view.
    const viewChatId = conn.view === "consent"
      ? consentPending()?.chatId ?? ""
      : conn.view === "show-chat"
        ? conn.focusedChatId
        : conn.view === "show-child"
          ? conn.displayedChild?.chatId ?? ""
          : "";
    return projectPanelHostState(
      {
        view: conn.view,
        viewChatId,
        selectedChatId: conn.focusedChatId,
        displayedChildId: conn.displayedChild?.childId,
        openChatIds: application ? application.registry.all().map(entry => entry.chatId) : [],
        chatOf: chatId => application?.registry.get(chatId)?.chat,
        // Hand-built fixtures may expose a partial facts seam; never throw from
        // host-state projection (dispatch is guarded, but a throw would refuse
        // commands this connection would otherwise accept).
        stateOf: chatId => {
          const state = application?.facts.chat?.(chatId)?.state;
          return state === undefined ? undefined : { lifecycle: state.lifecycle, binding: state.binding };
        },
        cachedOptionsOf: chatId => cachedOptionsFor(runtime, chatId),
        hiddenOptionsOf: chatId => hiddenOptionsOf(runtime, chatId),
        describeAuth: chatId => pendingRuntime()?.auth()?.describe(chatId),
        childIdsByChat: () => (application ? rowChildIdsByChat(application.registry.all()) : {}),
        pendingCloseChatId: pendingStopChatIdOf(conn.stopFlow),
        isLoading: chatId => loadOverlays.has(chatId),
        restartOffered: chatId => recoveryCtl.restartOffered(chatId),
        pendingRestartChatId: recoveryCtl.pendingRestart()?.chatId,
        armedNewSessionChatId: newSessionChatIdOf(conn.recoveryConfirmations),
      },
    );
  }

  /** Is this chat's session still opening? The opening tab's own claim
   * answers first; a reloaded tab reconstructs the fact from the live binding. */
  function openInFlight(chatId: string): boolean {
    if (loadOverlays.has(chatId)) return true;
    return entryOf(chatId)?.chat.state().binding.state === "opening-existing";
  }

  /** The overlay sub-line — the opening tab's own label, else the row
   * shape the VSIX uses (agent name · short cwd). */
  function openLabelOf(chatId: string): string {
    const mapped = loadOverlays.get(chatId);
    if (mapped !== undefined) return mapped;
    const entry = entryOf(chatId);
    return entry === undefined ? "" : `${entry.agentName} · ${shortCwd(entry.cwd)}`;
  }

  /** The live background work of a chat: the indicator text and the listed items. */
  function backgroundOf(chatId: string): ReturnType<typeof backgroundFactOf> {
    const application = conn.boundProjectId !== undefined ? deps.projects.get(conn.boundProjectId)?.application() : undefined;
    const fact = backgroundFactOf(application?.registry.get(chatId)?.chat.state().background);
    if (fact.backgroundText.length > 0) hadBackground.add(chatId);
    return fact;
  }

  function headerOf(chatId: string): ChatHeaderView | null {
    const header = conn.rootsPresentation?.headerOf(chatId) ?? null;
    if (header === null) return null;
    const background = backgroundOf(chatId);
    const state = entryOf(chatId)?.chat.state();
    return { ...header, ...(background.backgroundText.length > 0 ? background : {}), ...forkFactOf(state), ...accountFactsOf(state) };
  }

  /** The host-owned messages this tab shows, whole: on bind (also a reconnect,
   * which binds again), on a resync and when a chat is presented. The client
   * replaces its host-owned set with it, so nothing stale survives. */
  function postMessagesSnapshot(): void {
    const projectId = conn.boundProjectId;
    if (projectId === undefined || deps.messages === undefined) return;
    const list = deps.messages.existing(projectId)?.snapshot({ projectId, tabId }) ?? [];
    post({ t: "messages", list });
  }

  return {
    favoritesFor, cachedOptionsFor, hiddenOptionsOf, cachedCommandsFor, sessionMetaFacts, sessionMetaOf,
    postWelcome, childRowsOf,
    childIdsByChatOf, postRestart, postRecovery, hostState, openInFlight, openLabelOf, backgroundOf,
    headerOf, postMessagesSnapshot,
  };
}

export type ConnectionProjections = ReturnType<typeof createConnectionProjections>;
