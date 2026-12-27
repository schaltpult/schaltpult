// Composition root: every service is constructed explicitly here —
// no service locators, no lazy singletons. Panels/aggregates receive their
// dependencies as injections.

import * as vscode from "vscode";
import { client } from "@agentclientprotocol/sdk/unstable";
import type { ChildProcess } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { randomBytes } from "node:crypto";
import type { ConnectionIdentity } from "./domain/connectionIdentity.js";
import { spawnAgent, captureShellEnv, warmShellEnv } from "./connection/spawn.js";
import { secretRedactor } from "./util/secretRedactor.js";
import { errorMessage } from "./util/errorMessage.js";
import { createMessageFiles, MESSAGE_FILE_SCHEME } from "./vscode/messageFiles.js";
import { CHAT_EVENT_TEXT, createChatEventWatcher } from "./presentation/chatEvents.js";
import { MESSAGE_CAP } from "./client/composerSubmission.js";
import { createAttentionPort, createConfirmPort, createDialogPort, createModalErrorPort, createNativeMessagePort, OPEN_CHAT_LABEL } from "./vscode/nativeMessages.js";
import { isPlainObject } from "./util/guards.js";
import { runBoundary } from "./messages/boundary.js";
import type { BoundarySink } from "./messages/boundary.js";
import type { Failure } from "./messages/failure.js";
import { chatMessagePort } from "./messages/chatPort.js";
import type { SpawnedAgent } from "./connection/spawnTypes.js";
import {
  createProcessOwnership,
  type ProcessOwnership,
  spawnOwned,
} from "./host/processOwnership.js";
import { connectTransport } from "./connection/transport.js";
import { registerSessionUpdateListener } from "./protocol/sessionUpdateListener.js";
import { registerAgentRequestHandlers } from "./connection/connection.js";
import { observePermissionRequests } from "./connection/rawPermissionRequests.js";
import { createPermissionRules } from "./chat/permissionRules.js";
import { createPermissionRulesCommand, PERMISSION_RULES_COMMAND, VSCODE_RULES_PROJECT } from "./vscode/permissionRulesCommand.js";
import type { InitializeResult } from "./connection/initializeTypes.js";
import { connectV2Agent } from "./protocol/v2/connect.js";
import { v2ClientProfile } from "./protocol/v2/initialize.js";
import { protocolOf, type AcpPeer } from "./protocol/peer.js";
import { agentProtocolFingerprint } from "./protocol/negotiate.js";
import { getCatalog } from "./discovery/catalog.js";
import { literalFormToAgentDefinition, validateLiteralAgentForm, type AgentLiteralFormValues } from "./discovery/agentConfig.js";
import { AgentConfigurationRepository } from "./host/agentConfigurationRepository.js";
import type { AgentDefinition } from "./connection/spawnTypes.js";
import { createConsentStore } from "./discovery/consent.js";
import { createAgentInfoStore } from "./discovery/agentInfoStore.js";
import { createHistoryStore, createHistoryRecorder } from "./chat/historyStore.js";
import { createCapabilityCache } from "./discovery/capabilityCache.js";
import { createOptionsCache } from "./chat/optionsCache.js";
import { createPromptHistory } from "./chat/promptHistory.js";
import { createUnsentStore } from "./chat/unsentStore.js";
import { normalizeKeepUnsent, normalizePromptHistory } from "./domain/promptHistoryMode.js";
import { ADD_FILES_COMMAND, ADD_PROBLEMS_COMMAND, ADD_SELECTION_COMMAND, createAddToChat, createProblemActions } from "./vscode/addToChat.js";
import { createSavedPrompts } from "./chat/savedPrompts.js";
import { createModelFavorites } from "./chat/modelFavorites.js";
import { createCommandsCache } from "./discovery/commandsCache.js";
import { createDisplayModeState } from "./vscode/displayModeState.js";
import { createResetAllCommand, RESET_COMMAND_ID } from "./vscode/resetAll.js";
import { createLogLevelConfigHandler } from "./vscode/logLevelConfig.js";
import { createInputBoxPrompt, createVscodeConfigPort, createVscodeMementoPort } from "./vscode/resetAllPorts.js";
import type { DurableAutoApproveSetting } from "./subagents/interactions.js";
import { createAgentsProvider, SESSION_TREE_VIEW_ID } from "./agentsView/provider.js";
import type { AgentsValidatorState } from "./agentsView/intentValidator.js";
import { projectAgentsSnapshot } from "./agentsView/projection.js";
import { reopenOf, sessionLabel } from "./sessionTree/model.js";
import { openSessionLabel, openSessionOutcomeEffects, planOpenSession, type OpenSessionMessageKey } from "./sessionTree/openSession.js";
import { createSessionDeletion } from "./discovery/sessionDeletion.js";
import { createDiscoveryListing, type DiscoveryDeps } from "./discovery/discoveryListing.js";
import { createDiscoveryConnector } from "./discovery/discoveryConnection.js";
import { createV1Peer } from "./protocol/v1/peer.js";
import { createHistoryDiscoveryCoordinator } from "./host/historyDiscoveryCoordinator.js";
import { openSessionIdsOf, openSessionRefsOf, type OpenSessionRef } from "./sessionTree/model.js";
import { createDiscoveryAuthController } from "./host/discoveryAuthController.js";
import { createOpenSessionAction } from "./host/openSessionAction.js";
import {
  chooseHistoryFolder,
  copySessionId,
  deleteSession,
  forgetSession,
  loadMoreSessions,
} from "./host/historyCommands.js";
import { resolveWorkingDir, type WorkingDirUi } from "./util/workingDir.js";
import { createLogChannels, createTrafficConfigHandler, type LogChannels } from "./util/logging.js";
import { normalizeLogLevel } from "./util/log.js";
import { normalizeBusySendMode, sendNowDefaultOf } from "./domain/busySendMode.js";
import { createTelemetry } from "./util/telemetry.js";
import { isAuthIntent } from "./util/errors.js";
import { resolveClientVersion } from "./util/extensionVersion.js";
import { formatAboutDetail, readLicenseText, resolveAboutMetadata } from "./util/about.js";
import {
  createInactivityWatchdogWiring,
  productionWatchdogPorts,
  type InactivityWiring,
} from "./host/inactivityWiring.js";

// Re-exported for the composition tests that load this module.
export { createInactivityWatchdogWiring, productionWatchdogPorts, type InactivityWiring };
import { buildDebugReport } from "./util/debugReport.js";
import type { ChatConnection, ChatHooks } from "./chat/chatTypes.js";
import { createChatRegistry } from "./chat/chatRegistry.js";
import { createPanel } from "./vscode/panel.js";
import { normalizeChatLocation } from "./vscode/chatLocation.js";
import { createShutdown, resetShutdownCompletion } from "./vscode/shutdown.js";
import { type HostAggregateDeps } from "./application/chatService.js";
import { createChatApplication } from "./application/chatApplication.js";
import { createLocationService } from "./vscode/locationContentProvider.js";
import { createDiffService, type DiffUri } from "./vscode/diffContentProvider.js";
import { createAuthController } from "./connection/authController.js";
import type { ConfirmTerminalLaunch } from "./connection/terminalLaunchReview.js";
import type { AuthTerminal, TerminalLaunch } from "./connection/authFlow.js";
import { messageText } from "./messages/catalog.js";
import { createOverviewProvider, OVERVIEW_VIEW_ID } from "./agentOverview/provider.js";

const SAVED_PROMPTS_KEY = "schaltpult.savedPrompts";
const PERMISSION_RULES_KEY = "schaltpult.permissionRules";
const TURN_CONTEXT_KEY = "schaltpult.turnInProgress";
// Belt 2 of the Escape ladder — the schaltpult.cancelCurrentTurn
// keybinding's when clause also requires !schaltpult.popupOpen.
const POPUP_CONTEXT_KEY = "schaltpult.popupOpen";
// The same when clause requires the chat webview to hold keyboard focus: Escape in the
// Command Palette, an editor or a terminal belongs to them.
const CHAT_FOCUSED_CONTEXT_KEY = "schaltpult.chatFocused";
// Escape over the load overlay cancels the load — the
// schaltpult.cancelCurrentTurn keybinding yields while any focused overlay is up.
const LOAD_OVERLAY_CONTEXT_KEY = "schaltpult.loadOverlay";
// Escape in overview-local UI (menu,
// rename input, inline close confirmation) dismisses that UI renderer-side;
// this belt-2 key lets the global when-clause yield too (the
// clause itself is wired elsewhere).
const OVERVIEW_LOCAL_UI_CONTEXT_KEY = "schaltpult.overviewLocalUi";

let liveDispose: (() => Promise<void>) | undefined;
let activeChannels: LogChannels | undefined;
let activeRegistry: ReturnType<typeof createChatRegistry> | undefined;
let activeDiscovery: ReturnType<typeof createDiscoveryListing> | undefined;
/** Test seam: the history store wired by the last activate() call. */
let activeHistoryStore: ReturnType<typeof createHistoryStore> | undefined;
/** Test seam: the workspaceState wired by the last activate() call. */
let activeWorkspaceState: Parameters<typeof createConsentStore>[0] | undefined;
let lastAutoApproveSetting: () => DurableAutoApproveSetting = () => ({ mode: "ask" });
let lastSendNowDefault: () => boolean = () => false;
/** Activation-owned acquisition inventory — the deadline's
 * force sweep reaches owners the chat/discovery maps no longer reference. */
let activeOwnership: ProcessOwnership | undefined;
/** The two production process spawn adapters, for acquisition tests. */
let activeSpawnAdapters:
  | {
      discovery(agentDefinition: AgentDefinition, cwd: string): SpawnedAgent;
      chat(agentName: string, agentDefinition: AgentDefinition, cwd: string): SpawnedAgent;
    }
  | undefined;
/** Test seam: the chat-initialize hook (capability cache write, tree refresh,
 * expanded-branch listing start) as the chat aggregates call it. */
let activeChatInitialize:
  | ((agentName: string, peer: AcpPeer) => Promise<InitializeResult>)
  | undefined;
/** Test seam: the per-chat host deps factory the chat application uses. */
let activeChatHostDeps: ((agentName: string) => HostAggregateDeps) | undefined;
let attentionAdapter: (
  message: string,
  actions: readonly string[],
) => Thenable<string | undefined> = () => Promise.resolve(undefined);

/** VSIX layer naming: a workspace/folder override is this project's
 * layer; the user/default value is global. The effective value still comes
 * from the merged get() read (byte-identical VSIX outcome). */
function autoApproveLayerOf(
  inspection: { workspaceValue?: unknown; workspaceFolderValue?: unknown } | undefined,
): "global" | "project" {
  return inspection?.workspaceFolderValue !== undefined || inspection?.workspaceValue !== undefined
    ? "project"
    : "global";
}

export function activate(context: vscode.ExtensionContext): void {
  // Resolved once, before any channel or process exists — a missing
  // packaged version fails activation loudly instead of advertising a literal.
  const clientVersion = resolveClientVersion(context.extension);
  const config = () => vscode.workspace.getConfiguration("schaltpult");
  // One host-owned settings deep link shared by the Agents overflow and
  // the inactivity warning card. No renderer ever supplies the query.
  const openSettings = (target?: "inactivityWarningSeconds"): void => {
    const query = target === "inactivityWarningSeconds"
      ? "@id:schaltpult.inactivityWarningSeconds"
      : `@ext:${context.extension.id}`;
    void vscode.commands.executeCommand("workbench.action.openSettings", query);
  };
  const logLevelSetting = normalizeLogLevel(config().get("logLevel"));
  const channels: LogChannels = createLogChannels({
    createChannel: (name) => vscode.window.createOutputChannel(name),
    logTraffic: config().get<boolean>("logTraffic") === true,
    logLevel: logLevelSetting.level,
    now: () => new Date(),
  });
  activeChannels = channels;
  void warmShellEnv(channels.log); // off the interactive path: auth-terminal env capture never stalls the host
  resetShutdownCompletion(); // fresh activation publishes its own
  // Identify the running build in the channel — packaged builds carry
  // the version stamped from .vsix-version.
  channels.log.always(`Schaltpult ${clientVersion}`);
  if (logLevelSetting.diagnostic !== undefined) channels.log.warn(logLevelSetting.diagnostic);
  const handleLogLevelConfig = createLogLevelConfigHandler(channels.log);
  // Names and modes only: agent commands, args and env can hold secrets.
  const logSettings = (): void => {
    const setting = (key: string): string => JSON.stringify(config().get(key)) ?? "unset";
    const agents = config().get("agents");
    channels.log.debug(
      `settings: agents=${JSON.stringify(isPlainObject(agents) ? Object.keys(agents) : [])}, defaultWorkingDirectory=${setting("defaultWorkingDirectory")}, `
      + ["defaultChatLocation", "autoApprovePermissions", "busySendMode", "inactivityWarningSeconds", "promptHistory", "keepUnsent", "notifyWhenFinished", "responseReasoningDisplay", "responseToolCallDisplay", "logTraffic", "logLevel"]
        .map((key) => `${key}=${setting(key)}`).join(", "),
    );
  };
  channels.log.info(
    `activate: vscode=${vscode.version}, node=${process.version}, platform=${process.platform}-${process.arch}, remote=${vscode.env?.remoteName ?? "none"}, log level=${channels.log.level()}`,
  );
  channels.log.debug(
    `activate: trusted=${vscode.workspace.isTrusted}, workspaceFolders=${vscode.workspace.workspaceFolders?.length ?? 0}`,
  );
  logSettings();
  // Every acquired process is registered here BEFORE the spawn
  // adapter returns it, and released only when its retirement is confirmed
  // (SpawnOptions.onRetired) — never on root exit, map removal, or an
  // unconfirmed rejection that leaves the process tree alive.
  const ownership = createProcessOwnership({ log: channels.log });
  activeOwnership = ownership;
  const acquireSpawn = (agentDefinition: AgentDefinition, cwd: string): SpawnedAgent =>
    spawnOwned(ownership, onRetired => spawnAgent(agentDefinition, cwd, { baseEnv: captureShellEnv(channels.log), onRetired }));
  /** Trust-guarded discovery spawn adapter (the acquisition entry). */
  const discoverySpawn = (agentDefinition: AgentDefinition, cwd: string): SpawnedAgent => {
    // Refuse to spawn in an untrusted workspace (BEFORE spawn).
    if (!vscode.workspace.isTrusted) {
      throw new Error("Workspace is not trusted — agent process spawn refused.");
    }
    return acquireSpawn(agentDefinition, cwd);
  };
  // Inactivity watchdog composition root (clock/timer/policy injected).
  const inactivity = createInactivityWatchdogWiring({
    readSetting: () => config().get("inactivityWarningSeconds"),
    ports: productionWatchdogPorts,
    log: channels.log,
  });
  context.subscriptions.push({ dispose: () => inactivity.dispose() });
  // The repository owns scope-aware schaltpult.agents planning/writes; this
  // seam is the extension's ONLY configuration adaptation for it.
  const agentSettings = new AgentConfigurationRepository({
    inspectAgents: (resource) =>
      vscode.workspace.getConfiguration("schaltpult", resource as vscode.ConfigurationScope | undefined).inspect("agents") ?? {},
    effectiveAgents: (resource) =>
      vscode.workspace.getConfiguration("schaltpult", resource as vscode.ConfigurationScope | undefined).get("agents"),
    folderDefiningAgents: () => {
      const folder = (vscode.workspace.workspaceFolders ?? []).find((f) =>
        vscode.workspace.getConfiguration("schaltpult", f.uri).inspect("agents")
          ?.workspaceFolderValue !== undefined);
      return folder === undefined ? undefined : { resource: folder.uri };
    },
    writeAgents: async (value, target, resource) => {
      if (target === "folder") {
        // Resource-addressed update with target undefined writes folder scope.
        await vscode.workspace.getConfiguration("schaltpult", resource as vscode.ConfigurationScope | undefined).update("agents", value, undefined);
        return;
      }
      await config().update(
        "agents",
        value,
        target === "user" ? vscode.ConfigurationTarget.Global : vscode.ConfigurationTarget.Workspace,
      );
    },
  }, channels.log);

  // Built-in telemetry logger, constructed once and injected like
  // the log channels. telemetryLevel honoring is the logger's job (no manual
  // reads). v1 ships a no-op sender — no remote telemetry backend — so events
  // are observable only via the logger seam; swapping in a real sender later
  // is a one-line change. Payloads stay enums/counts/durations only.
  const telemetry = createTelemetry(vscode.env.createTelemetryLogger(
    { sendEventData: () => {}, sendErrorData: () => {} },
    {
      additionalCommonProperties: {
        appName: vscode.env.appName,
        uriScheme: vscode.env.uriScheme,
        appHost: vscode.env.appHost,
      },
    },
  ));
  telemetry.event("activation");
  // Read at request time so a settings flip applies to the
  // next request. get() names are relative to the `schaltpult` section — the key is
  // "autoApprovePermissions", NOT "schaltpult.autoApprovePermissions". The merged
  // value stays the authority; inspect() only names the defining layer.
  lastAutoApproveSetting = () => {
    if (config().get("autoApprovePermissions") !== "allowAll") return { mode: "ask" };
    return {
      mode: "allowAll",
      layer: autoApproveLayerOf(config().inspect("autoApprovePermissions")),
    };
  };
  lastSendNowDefault = () => sendNowDefaultOf(normalizeBusySendMode(config().get("busySendMode")).value);

  let retireAuth: (chatId: string) => void = () => {};  const registry = createChatRegistry((chatId) => retireAuth(chatId));
  activeRegistry = registry;
  const consent = createConsentStore(context.workspaceState, {
    log: channels.log,
    // A grant unblocks the history listing the consent gate held back. The
    // coordinator is created further down; the callback runs only after
    // activation, from the panel's consent accept.
    onGranted: (agentName) => coordinator.onConsentGranted(agentName),
  });
  // The two versioned workspaceState stores — session
  // metadata (metadata only, never transcripts) and the per-agent capability
  // cache that replaces every capability-probe spawn.
  const historyStore = createHistoryStore(context.workspaceState, { flushMs: 1000, log: channels.log });
  const capabilityCache = createCapabilityCache(context.workspaceState, { log: channels.log });
  // Last-known modes/models/configOptions per agent —
  // pre-fills provisional-chat pickers only; refreshed on real session
  // create/load/resume via the captureSessionOptions seam.
  const optionsCache = createOptionsCache(context.workspaceState, {
    log: channels.log,
    // Keyed to the agent definition: an edited command/args/env keys/protocol hides the old list.
    fingerprintOf: (agentName) => {
      const entry = catalogOf().find((candidate) => candidate.name === agentName);
      return entry === undefined ? undefined : agentProtocolFingerprint(entry.agentDefinition);
    },
  });
  // Agent-scoped model favorites — host-authoritative, flushed
  // alongside the other versioned stores on deactivate.
  const promptHistory = createPromptHistory(context.workspaceState, {
    enabled: () => normalizePromptHistory(config().get("promptHistory")).value === "save", log: channels.log,
  });
  promptHistory.settingChanged();
  const unsent = createUnsentStore(context.workspaceState, {
    enabled: () => normalizeKeepUnsent(config().get("keepUnsent")).value === "save", log: channels.log,
  });
  unsent.settingChanged();
  const savedPrompts = createSavedPrompts({
    load: () => Promise.resolve(context.globalState.get(SAVED_PROMPTS_KEY)),
    save: async document => { await context.globalState.update(SAVED_PROMPTS_KEY, document); },
  });
  const permissionRules = createPermissionRules({
    load: () => context.workspaceState.get(PERMISSION_RULES_KEY),
    save: async document => { await context.workspaceState.update(PERMISSION_RULES_KEY, document); },
  }, channels.log);
  const modelFavorites = createModelFavorites(context.workspaceState, { log: channels.log });
  // Last-advertised slash commands per agent — seeds '/'
  // completion in fresh chats; refreshed on every live commands op.
  const commandsCache = createCommandsCache(context.workspaceState, { log: channels.log });
  // The user's last Reasoning / Tool calls toggle — user-level like the
  // display settings; every cycle writes at once, nothing to flush.
  const displayModes = createDisplayModeState(context.globalState, { log: channels.log });
  const workspaceState = context.workspaceState;
  activeHistoryStore = historyStore;
  activeWorkspaceState = workspaceState;
  // Last reported agentInfo per agentName — overwritten on
  // every successful initialize, incl. reconnect re-initialize.
  const agentInfoStore = createAgentInfoStore();
  let pushAuthFlow: ((chatId: string) => void) | undefined;
  // Stable per-terminal wrappers: the controller matches a flow by terminal
  // identity, so the create/close seams must yield the SAME wrapper object.
  const wrappedTerminals = new WeakMap<vscode.Terminal, AuthTerminal>();
  const wrapTerminal = (terminal: vscode.Terminal): AuthTerminal => {
    let wrapped = wrappedTerminals.get(terminal);
    if (wrapped === undefined) {
      wrapped = {
        get exitStatus() {
          // A missing code counts as failure; only exit 0 authorizes reconnect.
          return terminal.exitStatus === undefined ? undefined : { code: terminal.exitStatus.code ?? 1 };
        },
        dispose: () => terminal.dispose(),
      };
      wrappedTerminals.set(terminal, wrapped);
    }
    return wrapped;
  };
  // The auth engine with the real VS Code terminal seams.
  // An explicitly interactive sign-in reveals AND focuses
  // the terminal — a hidden terminal panel never hides an in-flight login.
  const createAuthTerminal = (launch: TerminalLaunch): AuthTerminal => {
    const terminal = vscode.window.createTerminal({
      name: launch.name,
      cwd: launch.cwd,
      shellPath: launch.command,
      shellArgs: launch.args,
      env: launch.env,
    });
    terminal.show();
    return wrapTerminal(terminal);
  };
  authTerminalAdapter = createAuthTerminal;
  // The agent's method adds arguments and variables to the user's own command.
  const confirmTerminalLaunch: ConfirmTerminalLaunch = ({ text, detail }) =>
    createConfirmPort(vscode.window).confirm(text, "Run in terminal", { modal: true, detail });
  const authController = createAuthController({
    isAuthIntent,
    log: channels.log,
    createTerminal: createAuthTerminal,
    // The subscription must live in context.subscriptions — a discarded
    // disposable leaks for the extension-host lifetime across reloads.
    onDidCloseTerminal: (callback) => {
      context.subscriptions.push(
        vscode.window.onDidCloseTerminal((terminal) => callback(wrapTerminal(terminal))),
      );
    },
    captureShellEnv: () => captureShellEnv(channels.log),
    confirmLaunch: confirmTerminalLaunch,
    onFlowChange: (chatId) => pushAuthFlow?.(chatId),
  });
  retireAuth = (chatId) => authController.retire(chatId);

  const workingDirUi: WorkingDirUi = {
    showWorkspaceFolderPick: () => vscode.window.showWorkspaceFolderPick() as never,
    showOpenDialog: (options) =>
      vscode.window.showOpenDialog(options) as never,
  };

  const resolveCwd = () =>
    resolveWorkingDir(
      {
        config: { defaultWorkingDirectory: config().get<string>("defaultWorkingDirectory") },
        workspaceFolders: vscode.workspace.workspaceFolders,
      },
      workingDirUi,
    );

  let focusOpenSession: (ref: { agentName: string; cwd: string; sessionId: string }) => void = () => {};
  // The history-folder/discovery coordinator owns the
  // effective folder, the transition generation, listing state and refresh
  // markers; this file only wires VS Code events and commands to it.
  let coordinator: ReturnType<typeof createHistoryDiscoveryCoordinator> = undefined as never;
  const catalogOf = () => getCatalog({ agents: config().get("agents") }, channels.log);
  // The webview Agents view's snapshot source — the
  // SAME state assembly the old tree adapter read, fed through the pure
  // projection (buildSessionTree, labels/suffixes byte-verbatim).
  const deletingSessions = new Set<OpenSessionRef>();
  /** What "Forget" removes: the entry in the list and the unsent text. */
  const forgetSessionData = (agentName: string, cwd: string, sessionId: string): void => {
    historyStore.forget(agentName, cwd, sessionId);
    unsent.forget(agentName, cwd, sessionId);
  };
  const sessionTreeState = () => ({
      agents: catalogOf().map((e) => ({
        name: e.name,
        displayName: e.agentDefinition.displayName ?? e.name,
      })),
      historyCwd: coordinator.historyCwd(),
      capabilities: capabilityCache.snapshot(),
      entries: historyStore.snapshot(),
      consented: Object.fromEntries(catalogOf().map((e) => [e.name, consent.has(e.name, e.agentDefinition)])),
      listings: coordinator.snapshotListings(),
      refreshing: coordinator.refreshingSnapshot(),
      deleting: [...deletingSessions],
      openSessions: openSessionRefsOf(registry),
      now: Date.now(),
  });
  const agentsProject = (expandedAgents: ReadonlySet<string>) =>
    projectAgentsSnapshot({
      state: sessionTreeState(),
      expandedAgents,
      // No-capability-loss truth: the snapshot still carries
      // EVERY tier-2 row (visibleAgents = full catalog) while the expanded
      // flags follow the provider's UI set. The renderer hides
      // collapsed branches from those flags.
      visibleAgents: new Set(catalogOf().map((e) => e.name)),
      focusedRowId: null,
    });
  /** copySessionId/forgetSession adapters take the OLD tree-row shape
   * (contextValue + identities); rebuilt from the CURRENT projection row so
   * a stale/foreign sessionId yields undefined and routes nothing. Supplied
   * agentName/cwd narrow the match to the row's own identity triple. */
  const agentsSessionRow = (sessionId: string, agentName?: string, cwd?: string):
    | { contextValue: "acpSession.local" | "acpSession.live"; agentName: string; cwd: string; sessionId: string }
    | undefined => {
    const row = agentsValidatorStateRows().find((r) =>
      r.type === "session"
      && r.sessionId === sessionId
      && (agentName === undefined || r.agentName === agentName)
      && (cwd === undefined || r.cwd === cwd));
    if (row === undefined || row.agentName === undefined || row.cwd === undefined) return undefined;
    return {
      contextValue: row.source === "live" ? "acpSession.live" : "acpSession.local",
      agentName: row.agentName,
      cwd: row.cwd,
      sessionId,
    };
  };
  // Membership gates read the UNFILTERED model rows: every agent
  // branch fully expanded, so session rows exist regardless of UI collapse.
  const agentsValidatorState = (): AgentsValidatorState => {
    const rows = agentsValidatorStateRows();
    return {
      agentNames: rows.filter((r) => r.type === "agent").map((r) => r.agentName ?? ""),
      sessionIds: rows.filter((r) => r.type === "session").map((r) => r.sessionId ?? ""),
      // The open authority is a correlated triple, not two unrelated
      // memberships. Derived from the same unfiltered current projection.
      sessionRows: rows.flatMap((r) =>
        r.type === "session" && r.agentName !== undefined && r.cwd !== undefined && r.sessionId !== undefined
          ? [{ agentName: r.agentName, cwd: r.cwd, sessionId: r.sessionId }]
          : [],
      ),
    };
  };
  const agentsValidatorStateRows = () => agentsProject(new Set(catalogOf().map((e) => e.name))).rows;
  // The single allowed-open action shared by the native
  // command and the Agents webview action. The gate reads current host facts
  // at invocation, before any focus/history lookup/service spawn.
  let panelNotify: (key: OpenSessionMessageKey) => void = () => {};
  const openSession = createOpenSessionAction({
    allowed: (ref) => coordinator.openSessionAllowed(ref.agentName, ref.cwd, ref.sessionId),
    focus: (ref) => focusOpenSession(ref),
    notify: (key) => panelNotify(key),
  });
  const agentsView = createAgentsProvider({
    extensionUri: context.extensionUri,
    project: agentsProject,
    validatorState: agentsValidatorState,
    actions: {
      refresh: (agentName) => coordinator.refreshAgent(agentName),
      expandAgent: (agentName) => {
        // Expanding discovery needs consent (capabilities are unknown and the
        // listing refuses to spawn), so without it the click would be a silent
        // no-op: route to the consent card instead. The branch is already
        // marked expanded, so the grant itself starts the listing
        // (consent onGranted → onConsentGranted) — or, while the capability
        // cache is still unknown, the first chat initialize does (below).
        const entry = catalogOf().find((e) => e.name === agentName);
        if (entry !== undefined && !consent.has(agentName, entry.agentDefinition)) {
          void vscode.commands.executeCommand("schaltpult.grantAgentAccess", { agentName });
          return;
        }
        coordinator.expandAgent(agentName);
      },
      collapseAgent: (agentName) => coordinator.collapseAgent(agentName),
      chooseFolder: () => void vscode.commands.executeCommand("schaltpult.chooseHistoryFolder"),
      addAgent: () => void vscode.commands.executeCommand("schaltpult.addAgent"),
      editAgent: (agentName) => void vscode.commands.executeCommand("schaltpult.editAgent", { agentName }),
      removeAgent: (agentName) => void vscode.commands.executeCommand("schaltpult.removeAgent", { agentName }),
      copySessionId: (sessionId) => void vscode.commands.executeCommand("schaltpult.copySessionId", agentsSessionRow(sessionId)),
      forgetSession: (sessionId, agentName, cwd) =>
        void vscode.commands.executeCommand("schaltpult.forgetSession", agentsSessionRow(sessionId, agentName, cwd)),
      deleteSession: (ref) => {
        const { agentName, cwd, sessionId } = ref;
        void runBoundary(() => deleteSession({
          ref,
          row: agentsValidatorStateRows().find((r) => r.type === "session"
            && r.agentName === agentName && r.cwd === cwd && r.sessionId === sessionId),
          isOpen: () => registry.findBySession(agentName, cwd, sessionId) !== undefined,
          run: async () => {
            const entry = catalogOf().find((e) => e.name === agentName);
            if (entry === undefined) return { status: "not-allowed" };
            const outcome = await deletion.run(ref, entry.agentDefinition);
            if (outcome.status === "deleted") coordinator.dropSession(agentName, sessionId);
            return outcome;
          },
          deleting: deletingSessions,
          kept: { historyAndUnsent: { forget: forgetSessionData }, prompts: promptHistory },
          changed: () => refreshSessionTree(),
        }), commandSink);
      },
      // The hint row's cwd is deliberately NOT re-sent from the
      // webview — the discovery branch key is seeded from the same
      // coordinator.historyCwd() that produced the hint row, so the host-side
      // re-derivation is authoritative and the row-scoped cwd stays a pure
      // display projection.
      loadMore: (agentName) =>
        void vscode.commands.executeCommand("schaltpult.loadMoreSessions", { agentName, cwd: coordinator.historyCwd() }),
      openSession: (ref) => openSession(ref),
      consent: (agentName) => void vscode.commands.executeCommand("schaltpult.grantAgentAccess", { agentName }),
      authenticate: (agentName) =>
        void vscode.commands.executeCommand("schaltpult.treeAuthenticate", { agentName, cwd: coordinator.historyCwd() }),
    },
    log: channels.log,
  });
  const refreshSessionTree = () => agentsView.push();
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(SESSION_TREE_VIEW_ID, agentsView.provider),
    agentsView,
  );

  // --- The discovery listing service ---------------
  const discoveryDeps: Omit<DiscoveryDeps, "onEvent"> = {
    isTrusted: () => vscode.workspace.isTrusted,
    hasConsent: (agentName, launchTuple) => consent.has(agentName, launchTuple),
    spawnAgent: discoverySpawn,
    connect: createDiscoveryConnector({
      channels,
      clientVersion,
      log: channels.log,
      logLine: (line: string) => channels.log.info(line),
      definitionFor: (agentName) => catalogOf().find((entry) => entry.name === agentName)?.agentDefinition,
    }),
    initialize: async (agentName, peer, _negotiated) => {
      const init = await peer.initialize();
      // The same seam as chat initializes — a contradicting record
      // overwrites immediately and the tree re-selects its tier-2 source.
      capabilityCache.update(agentName, init.capabilities);
      refreshSessionTree();
      return init;
    },
    isAuthIntent,
    // The same persisted cache chat initializes write.
    versionCache: capabilityCache,
    log: channels.log,
  };
  const discovery = createDiscoveryListing({ ...discoveryDeps, onEvent: (target, event) => coordinator.handleEvent(target, event) });
  const deletion = createSessionDeletion(discoveryDeps);
  activeDiscovery = discovery;
  coordinator = createHistoryDiscoveryCoordinator({
    readSetting: () => {
      const setting = config().get<string>("defaultWorkingDirectory");
      return typeof setting === "string" && setting.length > 0 ? setting : undefined;
    },
    workspaceFolderPaths: () => (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath),
    catalog: () => catalogOf().map((e) => ({ name: e.name, agentDefinition: e.agentDefinition })),
    sessionListCapable: (agentName) => {
      const entry = catalogOf().find((e) => e.name === agentName);
      return entry !== undefined
        && capabilityCache.get(agentName)?.sessionList === true
        && consent.has(agentName, entry.agentDefinition);
    },
    listing: discovery,
    reconcile: (input) => historyStore.reconcile(input),
    refreshTree: refreshSessionTree,
    log: channels.log,
    hasLocalEntry: (agentName, cwd, sessionId) =>
      historyStore.entriesFor(agentName, cwd).some((e) => e.sessionId === sessionId),
    openSessionIds: (agentName, cwd) => openSessionIdsOf(registry, agentName, cwd),
  });
  // Workspace-folder membership changes route through the SAME folder
  // transition as settings edits and the explicit choice.
  context.subscriptions.push(
    vscode.workspace.onDidChangeWorkspaceFolders(() => coordinator.onWorkspaceFoldersChanged()),
  );

  // Target-owned discovery auth — native Quick
  // Pick over the advertised methods, same-connection agent retry, terminal
  // relaunch with intentional restart. NO synthetic chat-id routing: the chat
  // authController above is never touched by discovery, and this controller
  // never focuses a chat.
  const discoveryAuth = createDiscoveryAuthController(
    {
      log: channels.log,
      showQuickPick: async (items, options) => {
        const picked = await vscode.window.showQuickPick(
          items.map((i) => ({ label: i.label, description: i.description, detail: i.detail, methodId: i.methodId })),
          { title: options.title },
        );
        return picked === undefined ? undefined : items.find((i) => i.methodId === picked.methodId);
      },
      createTerminal: createAuthTerminal,
      notify: (text) => nativeMessages.notifyOutsidePanel("error", text),
      onDidCloseTerminal: (callback) => {
        context.subscriptions.push(
          vscode.window.onDidCloseTerminal((terminal) => callback(wrapTerminal(terminal))),
        );
      },
      captureShellEnv: () => captureShellEnv(channels.log),
      confirmLaunch: confirmTerminalLaunch,
    },
    {
      agentLabel: (agentName) => catalogOf().find((e) => e.name === agentName)?.agentDefinition.displayName ?? agentName,
      advertisedMethods: (target) => coordinator.authMethodsFor(target.agentName, target.cwd),
      ownsTarget: (target) => coordinator.ownsTarget(target),
      agentDefinitionFor: (agentName) => catalogOf().find((e) => e.name === agentName)?.agentDefinition,
      authenticateAndRetry: async (target, methodId) => {
        await discovery.authenticate(target.agentName, target.cwd, methodId);
        await coordinator.authenticateAction(target.agentName, target.cwd);
      },
      restartTarget: (target) => {
        // Exit 0 retires the captured branch and restarts the CURRENT
        // target once — refreshAgent re-checks capability/consent gates.
        if (coordinator.ownsTarget(target)) coordinator.refreshAgent(target.agentName);
      },
    },
  );

  const createHostDeps = (agentName: string): HostAggregateDeps => {
    // Per connection: built from the definition the chat last launched (each
    // reconnect launches again and refreshes it), so a launched argument or
    // environment value never reaches a stderr/crash row or an error detail.
    let redact: (text: string) => string = (text) => text;
    return {
      redact: (text) => redact(text),
      launchRedactor: () => redact,
      // The chat's record/crash/notice messages go through the panel's center (created with
      // the panel, after this closure; a chat only exists once the panel does).
      messages: chatMessagePort(
        {
          raise: ((...args: Parameters<typeof panel.messages.raise>) => panel.messages.raise(...args)) as typeof panel.messages.raise,
          clear: (key) => panel.messages.clear(key),
          dismiss: (key, episode) => panel.messages.dismiss(key, episode),
        },
        (outcome, detail) => panel.diagnoseMessage(outcome, detail),
      ),
      spawnAgent: (agentDefinition, cwd) => {
        // / research V4: refuse to spawn in an untrusted workspace.
        if (!vscode.workspace.isTrusted) {
          throw new Error("Workspace is not trusted — agent process spawn refused.");
        }
        redact = secretRedactor(agentDefinition);
        // The traffic tap is installed at the transport layer below.
        // Same env source as the auth terminals (captureShellEnv) so a
        // binary resolvable at sign-in also resolves for chat spawns.
        return acquireSpawn(agentDefinition, cwd);
      },
      createConnection: (
        child: ChildProcess,
        hooks: ChatHooks,
        identity: ConnectionIdentity,
        agentDefinition: AgentDefinition,
      ): ChatConnection => {
        if (protocolOf(agentDefinition) === 2) {
          return connectV2Agent({
            child,
            hooks,
            clientName: "vscode-schaltpult",
            clientVersion,
            profile: v2ClientProfile("vscode-schaltpult", clientVersion),
            tap: channels.bindTraffic(identity),
            log: channels.log,
            events: {
              permissionRequested: (rid) =>
                telemetry.event("permission_requested", rid !== undefined ? { requestId: rid } : undefined),
              permissionResponded: (outcome) => telemetry.event("permission_responded", { outcome }),
            },
          });
        }
        // Dynamic tap: the live connection starts logging the moment the
        // schaltpult.logTraffic setting flips — no reload.
        const requests = observePermissionRequests(connectTransport(child, channels.bindTraffic(identity)));
        const app = registerAgentRequestHandlers(
          // Session/update registers through the parser-slot
          // seam so draft frames are validated before any handler sees them.
          registerSessionUpdateListener(client({ name: "vscode-schaltpult" }), hooks),
          hooks,
          {
            // Request/outcome counts only — never option content.
            permissionRequested: (rid) =>
              telemetry.event("permission_requested", rid !== undefined ? { requestId: rid } : undefined),
            permissionResponded: (outcome) => telemetry.event("permission_responded", { outcome }),
          },
          requests.take,
        );
        const conn = app.connect(requests.stream);
        return {
          peer: createV1Peer(conn, undefined, { clientVersion }),
          close: (error) => conn.close(error),
        };
      },
      initialize: async (peer) => {
        const init = await peer.initialize();
        agentInfoStore.update(agentName, init.agentInfo);
        // Every successful initialize refreshes the persisted
        // capability cache — a contradicting record overwrites immediately.
        capabilityCache.update(agentName, init.capabilities);
        refreshSessionTree();
        // An expanded branch whose listing the capability/consent gate held
        // back starts now; a listing that already owns the target is left alone.
        if (agentsView.isExpanded(agentName)) coordinator.ensureListing(agentName);
        return init;
      },
      // Every create/load/resume capture refreshes this agent's cache.
      onSessionOptions: (view, spawnedFingerprint) => optionsCache.update(agentName, view, spawnedFingerprint),
      // Every advertised command list refreshes the cache.
      onCommands: (cmds) => commandsCache.update(agentName, cmds),
      // Read at request time so a settings flip applies to the next request.
      autoApproveSetting: lastAutoApproveSetting,
      permissionRules: permissionRules.forChat(VSCODE_RULES_PROJECT, agentName),
      sendNowDefault: () => lastSendNowDefault(),
      onGenerationRetire: (identity) => authController.retire(identity.chatId),
      createWatchdog: inactivity.create,
      telemetry,
      log: channels.log,
    };
  };

  // Test seam — the two production acquisition adapters. Both are
  // the exact functions the discovery listing and chat aggregates use.
  activeSpawnAdapters = {
    discovery: discoverySpawn,
    chat: (agentName, agentDefinition, cwd) => createHostDeps(agentName).spawnAgent(agentDefinition, cwd),
  };
  activeChatInitialize = (agentName, peer) => createHostDeps(agentName).initialize(peer);
  activeChatHostDeps = createHostDeps;

  const diffService = createDiffService({
    // The provider registration lives in context.subscriptions.
    registerContentProvider: (scheme, provider) =>
      vscode.workspace.registerTextDocumentContentProvider(scheme, {
        provideTextDocumentContent: (uri) => provider.provideTextDocumentContent(uri as unknown as DiffUri),
      }),
    diff: async (left, right, title, options) =>
      vscode.commands.executeCommand(
        "vscode.diff",
        vscode.Uri.from(left as { scheme: string; path: string; query: string }),
        vscode.Uri.from(right as { scheme: string; path: string; query: string }),
        title,
        options,
      ),
    showText: async (u, options) =>
      vscode.window.showTextDocument(vscode.Uri.from(u as { scheme: string; path: string; query: string }), options),
    randomToken: () => randomBytes(16).toString("hex"),
  });
  context.subscriptions.push(diffService.registration);

  const locationService = createLocationService({
    capture: async (filePath) => {
      const source = await vscode.workspace.openTextDocument(vscode.Uri.file(filePath));
      return { text: source.getText(), languageId: source.languageId, label: path.basename(filePath) };
    },
    registerContentProvider: (scheme, provider) =>
      vscode.workspace.registerTextDocumentContentProvider(scheme, provider),
    showText: async (uri, languageId, line) => {
      const captured = await vscode.workspace.openTextDocument(vscode.Uri.from(uri));
      const doc = await vscode.languages.setTextDocumentLanguage(captured, languageId);
      // Non-preview: a second Open file keeps the first tab open instead of
      // replacing it (VS Code preview-tab default).
      const editor = await vscode.window.showTextDocument(doc, { preview: false });
      if (line !== undefined && line > 0) {
        const ln = Math.min(line - 1, Math.max(0, doc.lineCount - 1));
        const pos = new vscode.Position(ln, 0);
        editor.selection = new vscode.Selection(pos, pos);
        editor.revealRange(new vscode.Range(pos, pos));
      }
    },
    randomToken: () => randomBytes(16).toString("hex"),
  });
  context.subscriptions.push(locationService.registration);

  // One clipboard seam — panel Copy buttons AND the tree's
  // Copy Session ID (silent, native clipboard, no toast).
  const copyText = async (text: string) => {
    await vscode.env.clipboard.writeText(text);
  };
  // Recorder wrapper — every metadata write re-renders the tree.
  const historyRecorder = createHistoryRecorder(historyStore);
  const history = {
    onSessionNew: (agentName: string, cwd: string, sessionId: string, firstPrompt?: string) => {
      historyRecorder.onSessionNew(agentName, cwd, sessionId, firstPrompt);
      refreshSessionTree();
    },
    onTitle: (agentName: string, cwd: string, sessionId: string, title: string) => {
      historyRecorder.onTitle(agentName, cwd, sessionId, title);
      refreshSessionTree();
    },
    onActivity: (agentName: string, cwd: string, sessionId: string) => {
      historyRecorder.onActivity(agentName, cwd, sessionId);
      refreshSessionTree();
    },
    // A session-gone reopen prunes the local entry.
    forget: (agentName: string, cwd: string, sessionId: string) => {
      historyStore.forget(agentName, cwd, sessionId);
      unsent.forget(agentName, cwd, sessionId);
      refreshSessionTree();
    },
    // Rung 3: read-only persisted-title lookup (no tree refresh).
    onPin: (agentName: string, cwd: string, sessionId: string, pinned: boolean) => historyStore.pin(agentName, cwd, sessionId, pinned),
    isPinned: (agentName: string, cwd: string, sessionId: string) => historyStore.entryFor(agentName, cwd, sessionId)?.pinned === true,
    onPrompt: (agentName: string, cwd: string, sessionId: string, text: string) => promptHistory.record({ agentName, cwd, sessionId, text }),
    titleOf: (agentName: string, cwd: string, sessionId: string) =>
      historyStore.entryFor(agentName, cwd, sessionId)?.title,
  };

  // The welcome launcher's default — the most-recently-used agent
  // for the current workspace cwd (fallback: the workspace-default folder,
  // else any agent). Display convenience only, never an authorization input.
  const recentAgentForCwd = (cwd: string | undefined): string | undefined => {
    const dir = cwd ?? coordinator.historyCwd();
    const entries = historyStore
      .snapshot()
      .filter((e) => dir === undefined || e.cwd === dir)
      .sort((a, b) => b.lastActiveAt - a.lastActiveAt);
    return entries[0]?.agentName;
  };

  // The chat application service — owns start/open/submit/
  // close operations and the aggregate application effects (auth routing,
  // gone prune, session metadata). The panel attaches presentation seams.
  const { service: chatService, facts, dispose: disposeChatApplication } = createChatApplication({
    registry,
    catalog: () => getCatalog({ agents: config().get("agents") }, channels.log),
    consent,
    resolveCwd,
    createHostDeps,
    history,
    unsent,
    auth: authController,
    log: channels.log,
  });
  context.subscriptions.push({ dispose: disposeChatApplication });
  // Decision 1: a message the user must act on reaches them natively when the panel
  // cannot show it (3B). 4G adds the other native calls: confirmations, the attention
  // pointer toast and the About sheet — every window.show*Message call lives in
  // vscode/nativeMessages.ts.
  const confirmPort = createConfirmPort(vscode.window);
  const attentionPort = createAttentionPort(vscode.window);
  const dialogPort = createDialogPort(vscode.window);
  const nativeMessages = createNativeMessagePort({
    window: vscode.window,
    openChat: (chatId) => {
      void revealPanel();
      panel.activateChat(chatId, "attention");
    },
    runAction: (message, actionId) => { panel.runMessageAction(message.key, actionId); },
  });
  const messageFiles = createMessageFiles({
    save: (chatId, text) => text.length > MESSAGE_CAP ? "too-long" : panel.setMessage(chatId, text) ? "saved" : "closed",
  });
  const messageFilesChanged = new vscode.EventEmitter<vscode.FileChangeEvent[]>();
  const refused = (uri: vscode.Uri) => vscode.FileSystemError.NoPermissions(uri);
  context.subscriptions.push(
    messageFilesChanged,
    vscode.workspace.registerFileSystemProvider(MESSAGE_FILE_SCHEME, {
      onDidChangeFile: messageFilesChanged.event,
      watch: () => new vscode.Disposable(() => {}),
      stat: (uri) => {
        const stat = messageFiles.stat(uri.path);
        if (stat === undefined) throw vscode.FileSystemError.FileNotFound(uri);
        return { type: vscode.FileType.File, ctime: 0, ...stat };
      },
      readFile: (uri) => {
        const content = messageFiles.read(uri.path);
        if (content === undefined) throw vscode.FileSystemError.FileNotFound(uri);
        return content;
      },
      writeFile: (uri, content) => {
        const problem = messageFiles.write(uri.path, content);
        if (problem !== undefined) throw vscode.FileSystemError.Unavailable(problem);
      },
      readDirectory: () => [],
      createDirectory: (uri) => { throw refused(uri); },
      delete: (uri) => { throw refused(uri); },
      rename: (uri) => { throw refused(uri); },
    }, { isCaseSensitive: true }),
    vscode.workspace.onDidCloseTextDocument((document) => {
      if (document.uri.scheme === MESSAGE_FILE_SCHEME) messageFiles.drop(document.uri.path);
    }),
  );
  const panel = createPanel(context, {
    registry,
    defaultChatLocation: normalizeChatLocation(config().get("defaultChatLocation")),
    chatService,
    facts,
    catalog: () => getCatalog({ agents: config().get("agents") }, channels.log),
    consent,
    recentAgent: recentAgentForCwd,
    // Native folder picker for the unified launcher's Change folder….
    pickFolder: async () =>
      (await vscode.window.showOpenDialog({
        canSelectFolders: true,
        canSelectFiles: false,
        canSelectMany: false,
      }))?.[0]?.fsPath,
    saveFile: async (name, text) => {
      const folder = vscode.workspace.workspaceFolders?.[0]?.uri;
      const target = await vscode.window.showSaveDialog({
        filters: { Markdown: ["md"] },
        ...(folder === undefined ? {} : { defaultUri: vscode.Uri.joinPath(folder, name) }),
      });
      if (target === undefined) return;
      try {
        await vscode.workspace.fs.writeFile(target, new TextEncoder().encode(text));
        await vscode.window.showTextDocument(target);
      } catch (error) {
        nativeMessages.notifyOutsidePanel("error", `The chat could not be saved: ${errorMessage(error)}`);
      }
    },
    editMessage: async (chatId, name, text) => {
      const uri = vscode.Uri.from({ scheme: MESSAGE_FILE_SCHEME, path: messageFiles.put(chatId, name, text) });
      messageFilesChanged.fire([{ type: vscode.FileChangeType.Changed, uri }]);
      await vscode.window.showTextDocument(uri, { preview: false });
    },
    promptHistory,
    setTurnInProgress: (on) => {
      void vscode.commands.executeCommand("setContext", TURN_CONTEXT_KEY, on);
    },
    setPopupOpen: (on) => {
      void vscode.commands.executeCommand("setContext", POPUP_CONTEXT_KEY, on);
    },
    setChatFocused: (on) => {
      void vscode.commands.executeCommand("setContext", CHAT_FOCUSED_CONTEXT_KEY, on);
    },
    setLoadOverlay: (on) => {
      void vscode.commands.executeCommand("setContext", LOAD_OVERLAY_CONTEXT_KEY, on);
    },
    openLocation: (path, line) => locationService.openLocation(path, line),
    homeDir: () => os.homedir(),
    pathExists: (p) => fs.existsSync(p),
    // Native read-only diff from captured text via the
    // acp-diff: provider — never temp files on disk.
    openDiff: (title, oldText, newText) => diffService.openDiff(title, oldText, newText),
    // Host-side clipboard (webview navigator may be gated).
    copyText,
    // URL-card opener — accept is gated on this resolving true.
    openExternal: async (url: string) => vscode.env.openExternal(vscode.Uri.parse(url)),
    auth: authController,
    // Return to chat reveals the panel via the existing
    // host command path — no new arbitrary command execution surface.
    revealPanel: () => {
      void revealPanel();
    },
    openInactivitySettings: () => openSettings("inactivityWarningSeconds"),
    // Literal-array write port — the exact ordered argv goes
    // to the repository untouched; no tokenization anywhere on this route.
    saveAgentLiteral: async (values: AgentLiteralFormValues, opts?: { deleteOldKey?: string }) => {
      const verdict = validateLiteralAgentForm(values);
      if (!verdict.ok) return { error: Object.values(verdict.errors)[0] ?? "invalid agent form" };
      const agentDefinition = literalFormToAgentDefinition(values);
      try {
        const result = await agentSettings.applyWrite(
          agentSettings.planWrite(
            values.name,
            agentDefinition,
            opts?.deleteOldKey !== undefined ? { deleteOldKey: opts.deleteOldKey } : undefined,
          ),
        );
        return result.status === "applied" ? { target: result.target } : { error: result.reason };
      } catch (error) {
        return { error: String(error) };
      }
    },
    // Removal adapter: plan now (the refusal is decided here), write
    // only after the confirmed per-chat teardown. The
    // recheck lives in the repository's applyRemoval.
    removeAgent: async (name: string) => {
      const planned = agentSettings.planRemoval(name);
      if (!planned.ok) return { ok: false as const, refuse: planned.refuse };
      return {
        ok: true as const,
        target: planned.target,
        apply: async (): Promise<
          { error?: string; target?: "folder" | "workspace" | "user"; revealed?: "folder" | "workspace" | "user" }
        > => {
          try {
            const result = await agentSettings.applyRemoval(name, planned.folderResource);
            if (result.status !== "applied") return { error: result.reason };
            return result.reveals === undefined
              ? { target: result.target }
              : { target: result.target, revealed: result.reveals };
          } catch (error) {
            return { error: String(error) };
          }
        },
      };
    },
    // Confirmations: a native non-modal warning; dismissal = cancel.
    confirm: confirmPort,
    nativeMessages,
    // "Details" on a host message: the client channel holds the numbered error line.
    showLog: () => channels.reveal(true),
    telemetry,
    log: channels.log,
    history,
    // Provisional chats pre-fill from the per-agent cache.
    cachedOptions: (agentName) => optionsCache.get(agentName),
    // Per-agent model favorites (host-authoritative store).
    modelFavorites,
    savedPrompts,
    savePermissionRule: draft => permissionRules.add(VSCODE_RULES_PROJECT, draft),
    // Fresh chats seed slash completion from the cache.
    cachedCommands: (agentName) => commandsCache.get(agentName),
    // Starting display modes: the last cycle, else the setting, else auto.
    displayDefaults: () => displayModes.defaults({
      reasoningMode: config().get("responseReasoningDisplay"),
      toolMode: config().get("responseToolCallDisplay"),
    }),
    persistDisplayMode: (kind, mode) => displayModes.cycle(kind, mode),
    // The attention channel's public notification adapter — the
    // installed non-modal showInformationMessage API verbatim (message +
    // actions; resolves with the chosen item or undefined on dismissal).
    showAttentionNotification: attentionPort.show,
  });
  attentionAdapter = attentionPort.show;
  panelNotify = panel.notify;
  pushAuthFlow = panel.onAuthFlowChange;
  // A tree row whose session is open focuses that
  // tab — never a second process; otherwise the cached advertisement picks
  // load (replay under overlay) or resume (empty + notice), and a list-only
  // agent is visibly non-openable.
  focusOpenSession = (ref) => {
    const hit = registry.findBySession(ref.agentName, ref.cwd, ref.sessionId);
    const catalogEntry = catalogOf().find((e) => e.name === ref.agentName);
    const capabilities = capabilityCache.get(ref.agentName);
    const historyEntry = hit === undefined
      ? historyStore.entryFor(ref.agentName, ref.cwd, ref.sessionId)
      : undefined;
    const plan = planOpenSession({
      ref,
      capabilities,
      historyEntry,
      alreadyOpen: hit !== undefined,
      entry: catalogEntry,
      consented: catalogEntry !== undefined && consent.has(catalogEntry.name, catalogEntry.agentDefinition),
    });
    void revealPanel();
    if (plan.kind === "refuse") {
      if (plan.reason === "consent-revoked") {
        panel.presentOpenSessionOutcome({ status: "consent-required", entry: plan.entry }, {
          ...ref,
          label: openSessionLabel(ref, historyEntry),
          via: reopenOf(capabilities),
        });
      } else {
        const key = openSessionOutcomeEffects({ kind: "refusal", reason: plan.reason }).noticeKey;
        if (key !== undefined) panel.notify(key);
      }
      return;
    }
    if (plan.alreadyOpen && hit !== undefined) {
      panel.activateChat(hit.chatId, "history"); // Shared §7.1 activation path
      return;
    }
    // The tree invokes the application service directly and requests
    // presentation of the result — pane lifetime never gates the operation.
    // openSession never rejects (failures are outcome values), belt-and-braces.
    void chatService
      .openSession({ ...ref, label: plan.label, via: plan.via })
      .then(
        (outcome) => panel.presentOpenSessionOutcome(outcome, { ...ref, label: plan.label, via: plan.via }),
        (error) => channels.log.error(`focusOpenSession: reopen failed: ${String(error)}`),
      );
  };
  // Live chats opening/closing changes the open-in-tab suffixes.
  context.subscriptions.push({ dispose: registry.onChatsChange(() => refreshSessionTree()) });

  /** Registers a command that leaves one debug line when it runs (id only, no arguments). */
  const registerCommand: typeof vscode.commands.registerCommand = (id, handler, thisArg) =>
    vscode.commands.registerCommand(id, (...args: unknown[]) => {
      channels.log.debug(`command: ${id}`);
      return handler.apply(thisArg, args);
    });
  /** 4G: every tree/palette command runs under the dispatcher boundary. A typed
   * failure becomes one message (the bar while the panel is open, otherwise the
   * native notification the command has always shown); a throw is never silent. */
  const commandSink: BoundarySink = {
    failure: (failure: Failure) => panel.reportFailure(failure),
    unexpected: (error: unknown) => {
      channels.log.error(`command: unexpected: ${String(error)}`);
      panel.reportFailure({ code: "internal.unexpected", cause: error });
    },
  };
  // The tab when the chat lives there (opening it if it is remembered but gone), else the sidebar view.
  const revealPanel = () => panel.location.reveal();
  // The Next input view-title action is disabled at zero attention
  // targets — the counts come from the same snapshot the overview renders.
  let overviewNextInput: boolean | undefined;
  context.subscriptions.push({
    dispose: panel.overview.subscribe((snapshot) => {
      const has = (snapshot.counts.needsInput ?? 0) > 0;
      if (has !== overviewNextInput) {
        overviewNextInput = has;
        void vscode.commands.executeCommand("setContext", "schaltpult.overviewNextInput", has);
      }
    }),
  });
  // Opt-in: tell when an agent is done while its chat is not in view. A question
  // of the agent has its own notification (the attention controller).
  const chatEvents = createChatEventWatcher();
  context.subscriptions.push({
    dispose: panel.overview.subscribe((snapshot) => {
      for (const event of chatEvents.observe(snapshot.cards.map(card => ({ projectId: "", projectName: "", card })))) {
        if (event.kind === "needs-answer" || event.kind === "needs-sign-in" || config().get("notifyWhenFinished") !== true) continue;
        if (vscode.window.state.focused && panel.isDisplayed(event.chatId)) continue;
        void attentionPort.show(`${event.title}: ${CHAT_EVENT_TEXT[event.kind]}`, [OPEN_CHAT_LABEL]).then((choice) => {
          if (choice !== OPEN_CHAT_LABEL) return;
          void revealPanel();
          panel.activateChat(event.chatId, "attention");
        });
      }
    }),
  });
  // The third native view — the shared coordinator's
  // snapshot stream drives the overview document; activation routes through
  // the SAME §7.1 path as the Agents tree (coordinator activation + Chat
  // reveal), never a second selection authority.
  const overview = createOverviewProvider({
    ...panel.overviewPort,
    extensionUri: context.extensionUri,
    closedRecently: registry.closedRecently,
    childIntents: {
      ...panel.overviewPort.childIntents,
      // Validated child intents — the coordinator is the single
      // authority; reveal follows selection exactly like a root activation.
      select: (chatId, childId) => {
        panel.overviewPort.childIntents.select(chatId, childId);
        void revealPanel();
      },
    },
    activate: (chatId) => {
      panel.activateChat(chatId, "overview");
      void revealPanel();
    },
    setLocalUiOpen: (open) => {
      void vscode.commands.executeCommand("setContext", OVERVIEW_LOCAL_UI_CONTEXT_KEY, open);
    },
    actions: {
      ...panel.overviewPort.actions,
      start: (fromChatId) => {
        void revealPanel();
        panel.overviewPort.actions.start(fromChatId);
      },
      nextInput: () => {
        void revealPanel();
        panel.overviewPort.actions.nextInput();
      },
    },
    log: channels.log,
  });
  const addToChat = createAddToChat({
    directory: () => panel.chatDirectory(),
    add: part => { if (panel.addToMessage(part)) void revealPanel(); },
    noChat: () => panel.notify("chats.none-open"),
  });
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(OVERVIEW_VIEW_ID, overview.provider, {
      webviewOptions: { retainContextWhenHidden: false },
    }),
    { dispose: overview.dispose },
    // Core six — chat-scoped commands resolve explicit chatIds.
    registerCommand("schaltpult.connectToAgent", () => {
      void revealPanel();
      panel.commands.connectToAgent();
    }),
    registerCommand("schaltpult.newConversation", () => {
      void revealPanel();
      void panel.commands.newConversation();
    }),
    registerCommand(ADD_SELECTION_COMMAND, () => addToChat.selection()),
    registerCommand(ADD_FILES_COMMAND, (row: unknown, rows: unknown) => addToChat.files(row, rows)),
    registerCommand(ADD_PROBLEMS_COMMAND, (uri: vscode.Uri, diagnostics: readonly vscode.Diagnostic[]) => addToChat.problems(uri, diagnostics)),
    vscode.languages.registerCodeActionsProvider({ scheme: "file" }, createProblemActions(), { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] }),
    registerCommand("schaltpult.switchChat", () => {
      void panel.commands.switchChat();
    }),
    registerCommand("schaltpult.cancelCurrentTurn", () => {
      void panel.commands.cancelCurrentTurn();
    }),
    registerCommand("schaltpult.stopChat", () => {
      void panel.commands.stopChat();
    }),
    // Palette setters routing into the same per-category
    // pickers as the in-pane options panel, on the focused chat.
    registerCommand("schaltpult.setAgentMode", () => {
      void panel.commands.setAgentMode();
    }),
    registerCommand("schaltpult.setAgentModel", () => {
      void panel.commands.setAgentModel();
    }),
    // --- Overview view-title actions --------------
    // One launcher behavior behind every New entry point:
    // the view-title New and Schaltpult: New Conversation invoke the same handler.
    registerCommand("schaltpult.overview.newConversation", () => {
      void revealPanel();
      void panel.commands.newConversation();
    }),
    registerCommand("schaltpult.overview.findConversation", () => {
      void panel.overviewActions.find();
    }),
    registerCommand("schaltpult.overview.nextInput", () => {
      void panel.overviewActions.nextInput();
    }),
    registerCommand("schaltpult.openChatPanel", () => {
      void revealPanel();
    }),
    registerCommand("schaltpult.openChatInEditor", () => panel.location.openInEditor()),
    registerCommand("schaltpult.moveChatToSidebar", () => panel.location.moveToSidebar()),
    // --- Agents tree ---------------------------------------------
    // Native folder picker — the
    // explicit choice updates the visible tier-1 cwd description and re-runs
    // the affected listings.
    registerCommand("schaltpult.chooseHistoryFolder", () =>
      chooseHistoryFolder({
        pickFolder: () => workingDirUi.showOpenDialog({
          canSelectFolders: true,
          canSelectFiles: false,
          canSelectMany: false,
        }),
        choose: (dir) => coordinator.chooseFolder(dir),
      })),
    // Silent clipboard copy of the full session id; a rejected
    // clipboard write is a visible error, never a silent success.
    registerCommand("schaltpult.copySessionId", (row: unknown) =>
      runBoundary(() => copySessionId(row, { copy: (text) => copyText(text) }), commandSink)),
    // Forget — local-store rows
    // only, unknown input validated BEFORE destructuring (source-authorized
    // adapter), native non-modal confirmation with the exact UI-SPEC copy,
    // removal via historyStore.forget only. The agent's own record is never
    // touched: that is "Delete Session at the Agent…".
    registerCommand("schaltpult.forgetSession", (row: unknown) =>
      runBoundary(() =>
        forgetSession(row, {
          entriesFor: (agentName, cwd) => historyStore.entriesFor(agentName, cwd),
          labelOf: (entry) => sessionLabel(entry),
          confirm: (text, confirmLabel, options) => confirmPort.confirm(text, confirmLabel, options),
          forget: forgetSessionData,
          applied: () => refreshSessionTree(),
        }), commandSink)),
    // Pagination against the open discovery connection.
    registerCommand("schaltpult.loadMoreSessions", (ref: unknown) =>
      runBoundary(() =>
        loadMoreSessions(ref, {
          currentFolder: () => coordinator.historyCwd(),
          targetFor: (agentName, cwd) => coordinator.targetFor(agentName, cwd),
          loadMore: (agentName, cwd) => coordinator.loadMoreAction(agentName, cwd),
        }), commandSink)),
    // Drop cached list state and re-run the listing (Retry rides
    // this too). Palette invocation without a row target refreshes every
    // live-source agent branch.
    registerCommand("schaltpult.refreshSessions", (ref?: { agentName?: string }) => {
      coordinator.refreshAgent(typeof ref?.agentName === "string" ? ref.agentName : undefined);
    }),
    // The consent leaf routes to the panel's existing card.
    registerCommand("schaltpult.grantAgentAccess", (ref?: { agentName?: string }) => {
      if (typeof ref?.agentName !== "string") return;
      void revealPanel();
      panel.requestConsent(ref.agentName);
    }),
    // Tree-scoped auth keyed by the CURRENT discovery
    // target — a native method picker, same-connection retry and terminal
    // relaunch, never a synthetic chat handle.
    registerCommand("schaltpult.treeAuthenticate", async (ref?: { agentName?: string; cwd?: string }) => {
      if (typeof ref?.agentName !== "string" || typeof ref?.cwd !== "string") return;
      // A stale rendered auth leaf (old folder) never authenticates —
      // targetFor yields only the current listing slot's target.
      const target = coordinator.targetFor(ref.agentName, ref.cwd);
      if (target === undefined) return;
      discoveryAuth.begin(target);
    }),
    // Internal (not palette-contributed): the session-row click target.
    registerCommand("schaltpult.openSession", (ref?: { agentName?: string; cwd?: string; sessionId?: string }) => {
      if (ref === undefined) return;
      const { agentName, cwd, sessionId } = ref;
      if (typeof agentName !== "string" || typeof cwd !== "string" || typeof sessionId !== "string") return;
      // The shared current-host action rejects a stale rendered row
      // before any effect — never reopened under the new folder.
      openSession({ agentName, cwd, sessionId });
    }),
    registerCommand("schaltpult.addAgent", () => {
      void revealPanel();
      panel.showAddForm();
    }),
    // D-edit: context-menu-only on agent rows; a malformed row arg
    // never reaches the panel seam.
    registerCommand("schaltpult.editAgent", (ref?: { agentName?: string }) => {
      if (typeof ref?.agentName !== "string") return;
      void revealPanel();
      panel.editAgent(ref.agentName);
    }),
    registerCommand("schaltpult.removeAgent", async (ref?: { agentName?: string }) => {
      void revealPanel();
      // D-remove-arg: an agent-row invocation skips the picker.
      if (typeof ref?.agentName === "string") {
        await panel.requestRemoveAgent(ref.agentName);
        return;
      }
      // De-picker (2026-11-07): removal is a row action — no palette picker.
      panel.notify("agents.remove-hint");
    }),
    // Sanitized JSON debug report in an untitled document — the
    // support artifact. Allow-listed projection only; nothing here
    // writes to the filesystem.
    registerCommand("schaltpult.debugAgentsConfig", async () => {
      const env = captureShellEnv(channels.log);
      const pathValue = typeof env.PATH === "string" ? env.PATH : (env.Path ?? "");
      const pathDirs = (typeof pathValue === "string" && pathValue.length > 0 ? pathValue.split(path.delimiter) : []);
      const catalog = getCatalog({ agents: config().get("agents") }, channels.log);
      const report = buildDebugReport({
        platform: process.platform,
        arch: process.arch,
        pathDirs,
        workspaceFolders: (vscode.workspace.workspaceFolders ?? []).map((f) => ({
          name: f.name,
          path: f.uri.fsPath,
        })),
        configLayers: config().inspect("agents") ?? {},
        catalogEntries: catalog,
        agentInfo: agentInfoStore.snapshot(),
        // Every recorded negotiation carries its version into the report.
        protocolInfo: Object.fromEntries(
          catalog.flatMap((entry) => {
            const record = capabilityCache.negotiatedVersion(
              entry.name,
              agentProtocolFingerprint(entry.agentDefinition),
            );
            return record !== undefined ? [[entry.name, record] as const] : [];
          }),
        ),
      });
      const doc = await vscode.workspace.openTextDocument({
        content: JSON.stringify(report, null, 2),
        language: "json",
      });
      await vscode.window.showTextDocument(doc);
      channels.log.info("debug agents config report generated");
    }),
  );

  // Reset-all (spec section 6): the flag pauses the configuration handlers below
  // for the rest of this activation; the window always reloads after the latch.
  let resetInProgress = false;
  const modalErrorPort = createModalErrorPort(vscode.window);
  const resetAll = createResetAllCommand({
    prompt: createInputBoxPrompt(),
    config: createVscodeConfigPort(context.extension.packageJSON),
    workspaceState: createVscodeMementoPort(context.workspaceState),
    globalState: createVscodeMementoPort(context.globalState),
    latchStores: () => {
      historyStore.latch();
      capabilityCache.latch();
      optionsCache.latch();
      modelFavorites.latch();
      promptHistory.latch();
      unsent.latch();
      savedPrompts.latch();
      permissionRules.latch();
      commandsCache.latch();
      consent.latch();
      panel.latchMessageDismissals();
      panel.location.latch();
      displayModes.latch();
    },
    drainStores: async () => {
      await Promise.all([
        historyStore.dispose(),
        capabilityCache.flush(),
        optionsCache.flush(),
        modelFavorites.flush(),
        promptHistory.flush(),
        unsent.flush(),
        savedPrompts.flush(),
        permissionRules.flush(),
        commandsCache.flush(),
        consent.flush(),
        panel.flushMessageDismissals(),
      ].map((flush) => flush.catch(() => undefined)));
    },
    setResetting: (on) => { resetInProgress = on; },
    clearWebviewState: (timeoutMs) => panel.clearWebviewState(timeoutMs),
    log: channels.log,
    showModalError: (text) => modalErrorPort.show(text),
    reloadWindow: async () => { await vscode.commands.executeCommand("workbench.action.reloadWindow"); },
  });

  context.subscriptions.push(
    // Arguments are ignored: the command has no programmatic bypass.
    registerCommand(RESET_COMMAND_ID, () => resetAll()),
    registerCommand("schaltpult.showLog", () => {
      telemetry.event("log_command");
      channels.reveal();
    }),
    registerCommand("schaltpult.openSettings", () => openSettings()),
    registerCommand(PERMISSION_RULES_COMMAND, createPermissionRulesCommand(permissionRules)),
    registerCommand("schaltpult.about", async () => {
      const metadata = resolveAboutMetadata(context.extension);
      const license = await readLicenseText(async (fileName) => {
        try {
          return await vscode.workspace.fs.readFile(
            vscode.Uri.joinPath(context.extensionUri, fileName),
          );
        } catch {
          return undefined;
        }
      });
      const actions = license === undefined ? [] : ["View License"];
      const picked = await dialogPort.show(
        metadata.displayName,
        { modal: true, detail: formatAboutDetail(metadata) },
        actions,
      );
      if (picked === "View License" && license !== undefined) {
        const document = await vscode.workspace.openTextDocument({
          content: license.text,
          language: "plaintext",
        });
        await vscode.window.showTextDocument(document);
      }
    }),
    registerCommand("schaltpult.showTraffic", async () => {
      telemetry.event("traffic_command");
      let updated = false;
      if (config().get<boolean>("logTraffic") !== true) {
        const enabled = await confirmPort.confirm(messageText("log.traffic-disabled"), "Enable & Show");
        if (!enabled) return;
        updated = true;
        await config().update("logTraffic", true, vscode.ConfigurationTarget.Global);
      }
      // After an update the config-change listener enables and reveals (no
      // double show). The explicit path covers only the already-enabled case,
      // and re-reads the effective setting: a concurrent disable during the
      // awaited warning/update must win — reveal never re-authorizes logging.
      if (!updated && config().get<boolean>("logTraffic") === true) {
        channels.enableTraffic().show?.();
      }
    }),
    vscode.workspace.onDidChangeConfiguration((e) => {
      // Reset-all quiesce: removing keys must not re-run discovery or re-render chats.
      if (resetInProgress) return;
      if (e.affectsConfiguration("schaltpult.logTraffic")) {
        createTrafficConfigHandler(channels)(config().get<boolean>("logTraffic") === true);
      }
      if (e.affectsConfiguration("schaltpult.logLevel")) {
        handleLogLevelConfig(config().get("logLevel"));
      }
      if (e.affectsConfiguration("schaltpult")) {
        channels.log.debug("settings: changed");
        logSettings();
      }
      const reasoningEdited = e.affectsConfiguration("schaltpult.responseReasoningDisplay");
      const toolEdited = e.affectsConfiguration("schaltpult.responseToolCallDisplay");
      if (reasoningEdited || toolEdited) {
        // An edited setting supersedes the last cycle of its slot, then the
        // open views re-seed.
        if (reasoningEdited) displayModes.reset("reasoning");
        if (toolEdited) displayModes.reset("tool");
        panel.onDisplayDefaultsChanged();
      }
      if (e.affectsConfiguration("schaltpult.agents")) {
        // Any schaltpult.agents change (command write, UI write, or a
        // hand settings.json edit) re-reads the catalog and pushes it live —
        // no staleness window. Idempotent full snapshot; own update() writes
        // firing the same event cannot corrupt the form-success sequence
        // (epoch guard in the panel).
        panel.onAgentsConfigChanged();
        // Agent definition identity changes invalidate applicable listings.
        coordinator.onCatalogChanged();
      }
      if (e.affectsConfiguration("schaltpult.inactivityWarningSeconds")) {
        // Live threshold/disable re-evaluation — no reload needed.
        inactivity.refresh();
      }
      if (e.affectsConfiguration("schaltpult.busySendMode")) {
        // Re-push the composer's Send now default fact to open chats.
        panel.onBusySendModeChanged();
      }
      if (e.affectsConfiguration("schaltpult.promptHistory")) promptHistory.settingChanged();
      if (e.affectsConfiguration("schaltpult.keepUnsent")) unsent.settingChanged();
      if (e.affectsConfiguration("schaltpult.defaultWorkingDirectory")) {
        // A settings edit rides the SAME folder transition as the
        // explicit choice and workspace-folder events.
        coordinator.onSettingChanged();
      }
      if (e.affectsConfiguration("schaltpult.defaultChatLocation")) {
        // The edit supersedes the workspace's remembered location and moves
        // the chat to the new default without taking focus.
        panel.location.setDefaultLocation(normalizeChatLocation(config().get("defaultChatLocation")));
      }
    }),
  );

  // Bounded 3 s teardown of ALL chats in parallel — close()
  // aborts setup RPCs and active turns, resolves pending interactions as
  // cancelled (tracker.teardown), then tree retirement. session/close is
  // skipped: an in-flight setup cannot guarantee it, and kill is authoritative.
  // Flush any pending debounced history write before teardown.
  liveDispose = createShutdown({
    ownership, discovery: { dispose: async () => { await Promise.all([discovery.dispose(), deletion.dispose()]); } }, registry, historyStore, capabilityCache, optionsCache, modelFavorites, promptHistory, unsent, savedPrompts, permissionRules,
    commandsCache, consent, panel, log: channels.log,
  });
}

/** Test seam: the channels created by the last activate() call. */
export function __logChannelsForTest(): LogChannels | undefined {
  return activeChannels;
}

/** Test seam: the chat registry created by the last activate() call — the
 * populated deactivation adapter test registers real aggregates on it. */
export function __chatRegistryForTest(): ReturnType<typeof createChatRegistry> | undefined {
  return activeRegistry;
}

/** Test seam: the discovery listing created by the last activate() call. */
export function __discoveryForTest(): ReturnType<typeof createDiscoveryListing> | undefined {
  return activeDiscovery;
}

/** Test seam: the activation-owned acquisition inventory. */
export function __processOwnershipForTest(): ProcessOwnership | undefined {
  return activeOwnership;
}

/** Test seam: both production process acquisition adapters. */
export function __spawnAdaptersForTest():
  | {
      discovery(agentDefinition: AgentDefinition, cwd: string): SpawnedAgent;
      chat(agentName: string, agentDefinition: AgentDefinition, cwd: string): SpawnedAgent;
    }
  | undefined {
  return activeSpawnAdapters;
}

/** Test seam: the history store created by the last activate() call. */
export function __historyStoreForTest(): ReturnType<typeof createHistoryStore> | undefined {
  return activeHistoryStore;
}

/** Test seam: the chat-initialize hook for one agent, as a chat aggregate
 * calls it after its connection's initialize RPC. */
export function __chatInitializeForTest():
  | ((agentName: string, peer: AcpPeer) => Promise<InitializeResult>)
  | undefined {
  return activeChatInitialize;
}

/** Test seam: the per-chat host deps exactly as the chat application builds them
 * (one call per chat; its redactor follows that chat's launches). */
export function __chatHostDepsForTest(): ((agentName: string) => HostAggregateDeps) | undefined {
  return activeChatHostDeps;
}

/** Test seam: the workspaceState object backing the versioned stores. */
export function __workspaceStateForTest(): Parameters<typeof createConsentStore>[0] | undefined {
  return activeWorkspaceState;
}

/** Test seam: the public notification adapter from the last
 * activate() call — tests drive it against the vscode stub. */
export function __attentionAdapterForTest():
  | ((message: string, actions: readonly string[]) => Thenable<string | undefined>)
  | undefined {
  return attentionAdapter === defaultAttentionAdapter ? undefined : attentionAdapter;
}
const defaultAttentionAdapter = attentionAdapter;

// Test seam: the auth terminal adapter wired by the last activate().
let authTerminalAdapter: ((launch: TerminalLaunch) => AuthTerminal) | undefined;

/** Test seam: the autoApproveSetting adapter wired by the last activate()
 * call — reads through the real getConfiguration("schaltpult") section semantics. */
export function __autoApproveSettingForTest(): DurableAutoApproveSetting {
  return lastAutoApproveSetting();
}

/** Test seam: the busy-send default wired by the last activate() call. */
export function __sendNowDefaultForTest(): boolean {
  return lastSendNowDefault();
}

/** Test seam: the auth terminal adapter wired by the last activate()
 * call — the real createTerminal/show reveal policy, driven directly. */
export function __authTerminalAdapterForTest(): (
  launch: TerminalLaunch,
) => AuthTerminal {
  if (!authTerminalAdapter) throw new Error("activate() has not run");
  return authTerminalAdapter;
}

export function deactivate(): Thenable<void> {
  // Budget-capped Thenable: the host waits at most ~3 s.
  return liveDispose?.() ?? Promise.resolve();
}
