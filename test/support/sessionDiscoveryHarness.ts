// 06-05 (G-06-2): shared compiled-extension harness for the session-discovery
// refresh regressions. Drives the REAL activate() / provider /
// discoveryListing / initializeConnection / model / stores — only VS Code, the
// spawn/transport/RPC boundaries, and the unused chat panel are stubbed. The
// real agent-version greeting is observed from the real initialize path
// (D-02), never fabricated.
//
// Composition facade: vscodeExtensionProbe owns the vscode API/loader,
// discoveryAgentFake owns the discovery RPC/spawn seams, and
// sessionDiscoveryQueries owns the webview row/provider adapter.

import assert from "node:assert/strict";
import * as path from "node:path";
import { encodeConsentIdentity } from "../../src/storage/consentIdentity.js";
import { messageText } from "../../src/messages/catalog.js";
import type { MessageCode } from "../../src/messages/model.js";
import { failureText } from "../../src/messages/boundary.js";
import type { Failure } from "../../src/messages/failure.js";
import {
  loadExtension,
  createVscodeExtensionProbe,
  type QuickPickView,
  type TerminalLaunchView,
  type QuickPickResponder,
} from "./vscodeExtensionProbe.js";
import {
  createDiscoveryAgentFake,
  type FakeDiscoveryConn,
} from "./discoveryAgentFake.js";
import {
  createDiscoveryQueries,
  type ProviderLike,
  type SessionRowLike,
  type WebviewSnapshot,
} from "./sessionDiscoveryQueries.js";

export type { QuickPickView, TerminalLaunchView, FakeDiscoveryConn, ProviderLike, SessionRowLike };

/** One SessionInfo-shaped row the fake agent reports. */
export type FakeSession = { sessionId: string; cwd: string; title?: string; updatedAt?: string };

export type HarnessOpts = {
  agentName?: string;
  /** Catalog agents beyond the primary one (FIX-17 correlation negatives). */
  extraAgents?: string[];
  agentDefinitionCommand?: string;
  cwd?: string;
  /** Seeded capability cache record (D-00 gate). Default: sessionList+loadSession. */
  caps?: { sessionList?: boolean; loadSession?: boolean; sessionResume?: boolean };
  /** Seed no capability cache record at all — the agent's capabilities are
   * unknown until a real initialize delivers them (default: seeded). */
  unknownCapabilities?: boolean;
  consented?: boolean;
  /** Custom initialize responder (default: a valid v1 greeting). */
  initializeRequest?: () => Promise<unknown> | unknown;
  /** Custom session/list responder. */
  listRequest?: (params: { cwd?: string; cursor?: string }) => Promise<unknown> | unknown;
  /** Custom connect seam per spawned process (default: the fake RPC boundary).
   * 06.2 (B01/T02): throw here to reproduce setup failure after spawn. */
  connect?: (spawnOrdinal: number) => FakeDiscoveryConn;
  /** 06.2 (T02): number of leading connect() calls that throw after spawn. */
  connectFailures?: number;
  /** 06.2 (T02): custom process-kill seam per spawned owner (defer the
   * promise to observe kill initiation separately from completion). */
  kill?: (spawnOrdinal: number) => Promise<void>;
  /** Workspace trust (T-6-08/A4 gate). Default true. */
  trusted?: boolean;
  /** Seeded local metadata-store entries (HIST-03/HIST-04 reconciliation). */
  localHistory?: Array<{ agentName?: string; sessionId: string; cwd?: string; title?: string }>;
  /** showOpenDialog answer for schaltpult.chooseHistoryFolder (fsPath strings). */
  openDialogResult?: string[];
  /** Initial schaltpult.defaultWorkingDirectory (overridable later via setSetting). */
  defaultWorkingDirectory?: string;
  /** 06.2-08 (B09/D-03): native picker responder. Default: Escape (undefined). */
  /** Decline the review shown before a terminal sign-in (default: approve). */
  declineTerminal?: boolean;
  quickPick?: QuickPickResponder;
  /** 06.2-08 (T-06.2-14): make window.createTerminal throw after recording. */
  terminalCreateError?: string;
};

export type SessionDiscoveryHarness = {
  activate(): void;
  deactivate(): Promise<void>;
  /** The compiled provider (real rows from the pure model). */
  provider: ProviderLike;
  /** Registered command handlers (real registrations from activate()). */
  commands: Map<string, (...args: unknown[]) => unknown>;
  /** Every vscode.commands.executeCommand call (id + arguments). */
  executedCommands: Array<{ command: string; args: unknown[] }>;
  /** Observational reads (never user intent). */
  readRoot(): SessionRowLike[];
  readChildren(agent: SessionRowLike): SessionRowLike[];
  /** Explicit workbench expand/collapse events. */
  fireExpand(element: SessionRowLike): void;
  fireCollapse(element: SessionRowLike): void;
  /** One coalesced workbench turn of microtasks. */
  turn(times?: number): Promise<void>;
  /** Drains the queued invalidation/readback queue: one coalesced root
   * invalidation per turn re-reads the expanded branch. Returns the number
   * of drained turns; asserts boundedness (finite — no sleep scheduling). */
  drainWorkbench(maxTurns?: number): Promise<number>;
  /** Pending queued invalidations (0 = quiescent). */
  pendingRefreshes(): number;
  counts: {
    spawns: number;
    initialize: number;
    list: number;
    kills: number;
    closes: number;
    /** FIX-17: panel.activateChat calls (focus an existing session). */
    focus: number;
    /** FIX-17: historyStore.entriesFor calls made OUTSIDE the coordinator's
     * authorization probe — i.e. the downstream label lookup. */
    historyLookups: number;
  };
  /** FIX-17: every openSessionAllowed evaluation on the real coordinator. */
  gateChecks: Array<{ agentName: string; cwd: string; sessionId: string }>;
  /** FIX-17: real provider inbound message through the resolved webview. */
  receiveIntent(raw: unknown): void;
  /** Simulate an already-open chat for focus-existing coverage. */
  markSessionOpen(ref: { agentName: string; cwd: string; sessionId: string }): void;
  /** Spawn ordinal of every killed process, in kill order (per-owner trace). */
  killLog: number[];
  /** Spawn ordinal of every forced process, in force order (FIX-15). */
  forceLog: number[];
  /** Connection ordinal of every closed connection, in close order. */
  closeLog: number[];
  /** Connection ordinal that served each session/list request. */
  listConnLog: number[];
  /** Every `session/list` cursor param ("FIRST" when absent). */
  cursors: string[];
  /** Count of real initialize greetings ("agent x.y.z · ACP v1") in the client log. */
  greetingCount(): number;
  logs: string[];
  /** Tree-item iconPath ids observed for the agent row across reads. */
  agentIcons: string[];
  /** The workspaceState backing map (read schaltpult.history / caches). */
  store: Map<string, unknown>;
  /** authenticate(methodId) calls on parked discovery connections. */
  authRequests: string[];
  /** cwd param of every session/list request. */
  listCwds: string[];
  /** schaltpult.grantAgentAccess routings to the panel consent card (D-04). */
  consentRequests: string[];
  /** The real consent store's grant — the panel's consent/accept write —
   * including its onGranted hook (the listing the consent gate held back). */
  grantConsent(agentName: string, launchTuple: { command: string; args?: string[] }): void;
  /** Drive the chat-initialize hook with a settled initialize result (the
   * capability-cache write + expanded-branch listing check a real chat start
   * performs); the chat itself stays stubbed. */
  chatInitialize(agentName: string, init: unknown): Promise<unknown>;
  /** 06.2-07: live-editable schaltpult.defaultWorkingDirectory (B06 transitions). */
  setSetting(value: string | undefined): void;
  /** 06.2-07: fire onDidChangeConfiguration for one key. */
  fireConfiguration(key: string): void;
  /** 06.2-07: replace workspace folders and fire the event. */
  setWorkspaceFolders(paths: string[]): void;
  /** 06.2-07: replace the schaltpult.agents agent definition map and fire the event. */
  setAgentDefinitionCommand(command: string): void;
  /** 06.2-07: openExistingSession invocations (stale-click trace). */
  openSessionRequests: Array<{ agentName: string; cwd: string; sessionId: string }>;
  /** 06.2-08: every native Quick Pick presentation (title + rendered items). */
  quickPicks: QuickPickView[];
  /** 06.2-13 (B13): every warning/info/error notification text, in order. */
  windowMessages: string[];
  /** 06.2-08: every terminal launch (literal argv/env, never logged). */
  terminalLaunches: TerminalLaunchView[];
  /** Names of created terminals whose show() was called. */
  terminalShows: string[];
  /** 06.2-08: fire onDidCloseTerminal for the most recently created terminal. */
  closeTerminal(exitCode: number | undefined): void;
  cwd: string;
  agentName: string;
};

/** Root repo dir (this file runs compiled from dist-test/test/support/). */
const ROOT = path.resolve(__dirname, "..", "..", "..");
const EXT_PATH = path.join(ROOT, "dist-test", "src", "extension.js");
// 27-05: the SDK client factory moved into this module when the discovery
// connector was extracted; the SDK fake must follow it or the real SDK is
// used with a stub child that has no stdio.
const DISCOVERY_CONNECTION_PATH = path.join(ROOT, "dist-test", "src", "discovery", "discoveryConnection.js");
const PEER_CONNECT_PATH = path.join(ROOT, "dist-test", "src", "protocol", "peerConnect.js");
const SRC_DIR = path.join(ROOT, "dist-test", "src");

export function createSessionDiscoveryHarness(opts: HarnessOpts = {}): SessionDiscoveryHarness {
  const agentName = opts.agentName ?? "mock";
  const agentNames = [agentName, ...(opts.extraAgents ?? [])];
  const agentDefinitionCommand = opts.agentDefinitionCommand ?? "discovery-agent";
  const cwd = opts.cwd ?? "/ws";
  const caps = {
    sessionList: true,
    loadSession: true,
    sessionResume: false,
    ...(opts.caps ?? {}),
  };

  const counts = {
    spawns: 0, initialize: 0, list: 0, kills: 0, closes: 0, focus: 0, historyLookups: 0,
  };
  const gateChecks: Array<{ agentName: string; cwd: string; sessionId: string }> = [];
  const openSessionRefs: Array<{ agentName: string; cwd: string; sessionId: string; chatId: string }> = [];
  // Depth of the coordinator's own local-history membership probe: entriesFor
  // calls made inside it are authorization, not downstream lookup.
  let gateProbeDepth = 0;
  const consentRequests: string[] = [];
  const openSessionRequests: Array<{ agentName: string; cwd: string; sessionId: string }> = [];
  let consentStore:
    | { grant(agentName: string, launchTuple: { command: string; args?: string[] }): void }
    | undefined;

  const store = new Map<string, unknown>();
  if (opts.consented !== false) {
    // B11: seed the versioned tuple — legacy ambiguous strings no longer confer trust.
    store.set("consentedAgents", [encodeConsentIdentity(agentName, { command: agentDefinitionCommand })]);
  }
  if (opts.unknownCapabilities !== true) {
    store.set("schaltpult.capabilityCache", { version: 1, agents: { [agentName]: caps } });
  }
  if (opts.localHistory !== undefined) {
    store.set("schaltpult.history", {
      version: 1,
      entries: opts.localHistory.map((e) => ({
        agentName: e.agentName ?? agentName,
        cwd: e.cwd ?? cwd,
        sessionId: e.sessionId,
        ...(e.title !== undefined ? { title: e.title } : {}),
        createdAt: 1,
        lastActiveAt: 1,
      })),
    });
  }

  const probe = createVscodeExtensionProbe({
    agentName,
    agentNames,
    cwd,
    agentDefinitionCommand,
    defaultWorkingDirectory: opts.defaultWorkingDirectory,
    trusted: opts.trusted !== false,
    ...(opts.quickPick !== undefined ? { quickPick: opts.quickPick } : {}),
    ...(opts.openDialogResult !== undefined ? { openDialogResult: opts.openDialogResult } : {}),
    ...(opts.declineTerminal !== undefined ? { declineTerminal: opts.declineTerminal } : {}),
    ...(opts.terminalCreateError !== undefined ? { terminalCreateError: opts.terminalCreateError } : {}),
  });

  const fake = createDiscoveryAgentFake({
    counters: counts,
    agentName,
    cwd,
    ...(opts.initializeRequest !== undefined ? { initializeRequest: opts.initializeRequest } : {}),
    ...(opts.listRequest !== undefined ? { listRequest: opts.listRequest } : {}),
    ...(opts.connect !== undefined ? { connect: opts.connect } : {}),
    ...(opts.connectFailures !== undefined ? { connectFailures: opts.connectFailures } : {}),
    ...(opts.kill !== undefined ? { kill: opts.kill } : {}),
  });

  const queries = createDiscoveryQueries();
  let sendIntent: ((raw: unknown) => void) | undefined;

  const bustPaths = [
    EXT_PATH,
    // 27-05: the connector module caches its `client`/`connectTransport`
    // bindings; re-resolve it per activation against THIS harness's fakes.
    DISCOVERY_CONNECTION_PATH,
    PEER_CONNECT_PATH,
    // The provider binds vscode at require time; under the full suite an
    // earlier harness may have cached it against a stub without
    // TreeItemCollapsibleState. Re-resolve it against this harness's api.
    path.join(ROOT, "dist-test", "src", "agentsView", "provider.js"),
  ];

  const context = {
    subscriptions: [] as unknown[],
    extension: { packageJSON: { version: "0.0.0-test" } },
    workspaceState: {
      get: (k: string) => store.get(k),
      update: (k: string, v: unknown) => {
        store.set(k, v);
      },
    },
  };

  const loaded = loadExtension({
    api: probe.api,
    bust: bustPaths,
    extensionPath: EXT_PATH,
    srcDir: SRC_DIR,
    intercept: (ctx) => {
      const { request, rest, parent, origLoad, thisArg } = ctx;
      // 9B: the extension and the discovery connector now sit in different
      // directories, so a relative request is compared by its resolved path.
      const canon = (name: string): boolean =>
        request.startsWith(".") && parent?.filename !== undefined
          ? path.resolve(path.dirname(parent.filename), request) === path.join(SRC_DIR, name)
          : false;
      if (!(parent?.filename === EXT_PATH || parent?.filename === DISCOVERY_CONNECTION_PATH || parent?.filename === PEER_CONNECT_PATH)) {
        return { matched: false };
      }
      if (request === "@agentclientprotocol/sdk/unstable") {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const realSdk = require("@agentclientprotocol/sdk/unstable") as Record<string, unknown>;
        return { matched: true, value: fake.sdkClientModule(realSdk) };
      }
      if (canon("connection/spawn.js")) return { matched: true, value: fake.spawnModule() };
      if (canon("connection/transport.js")) return { matched: true, value: { connectTransport: () => ({}) } };
      if (canon("discovery/consent.js")) {
        const real = origLoad.apply(thisArg, [request, ...rest]) as {
          createConsentStore: (...args: unknown[]) => NonNullable<typeof consentStore>;
        };
        return {
          matched: true,
          value: {
            ...real,
            createConsentStore: (...args: unknown[]) => {
              consentStore = real.createConsentStore(...args);
              return consentStore;
            },
          },
        };
      }
      if (canon("chat/historyStore.js")) {
        const real = origLoad.apply(thisArg, [request, ...rest]) as {
          createHistoryStore: (...args: unknown[]) => {
            entriesFor(agentName: string, cwd: string): unknown[];
          };
        };
        return {
          matched: true,
          value: {
            ...real,
            createHistoryStore: (...args: unknown[]) => {
              const store_ = real.createHistoryStore(...args);
              const entriesFor = store_.entriesFor.bind(store_);
              store_.entriesFor = (name: string, cwd_: string) => {
                if (gateProbeDepth === 0) counts.historyLookups += 1;
                return entriesFor(name, cwd_);
              };
              return store_;
            },
          },
        };
      }
      if (request === "./host/historyDiscoveryCoordinator.js") {
        const real = origLoad.apply(thisArg, [request, ...rest]) as {
          createHistoryDiscoveryCoordinator: (deps: Record<string, unknown>) => {
            openSessionAllowed(agentName: string, cwd: string, sessionId: string): boolean;
          };
        };
        return {
          matched: true,
          value: {
            ...real,
            createHistoryDiscoveryCoordinator: (deps: Record<string, unknown>) => {
              const local = deps.hasLocalEntry as
                | ((agentName: string, cwd: string, sessionId: string) => boolean)
                | undefined;
              const wrapped = local === undefined
                ? deps
                : {
                    ...deps,
                    hasLocalEntry: (name: string, cwd_: string, sessionId: string) => {
                      gateProbeDepth += 1;
                      try {
                        return local(name, cwd_, sessionId);
                      } finally {
                        gateProbeDepth -= 1;
                      }
                    },
                  };
              const coordinator = real.createHistoryDiscoveryCoordinator(wrapped);
              const allowed = coordinator.openSessionAllowed.bind(coordinator);
              coordinator.openSessionAllowed = (name: string, cwd_: string, sessionId: string) => {
                gateChecks.push({ agentName: name, cwd: cwd_, sessionId });
                return allowed(name, cwd_, sessionId);
              };
              return coordinator;
            },
          },
        };
      }
      if (canon("chat/chatRegistry.js")) {
        const real = origLoad.apply(thisArg, [request, ...rest]) as {
          createChatRegistry: (deps: unknown) => {
            findBySession(agentName: string, cwd: string, sessionId: string): { chatId: string } | undefined;
          };
        };
        return {
          matched: true,
          value: {
            ...real,
            createChatRegistry: (deps: unknown) => {
              const registry = real.createChatRegistry(deps);
              const findBySession = registry.findBySession.bind(registry);
              registry.findBySession = (name: string, cwd_: string, sessionId: string) =>
                openSessionRefs.find(
                  (o) => o.agentName === name && o.cwd === cwd_ && o.sessionId === sessionId,
                ) ?? findBySession(name, cwd_, sessionId);
              return registry;
            },
          },
        };
      }
      if (request === "./application/chatApplication.js") {
        // A08 (06.2-21): the tree now invokes the service directly —
        // record the same reopen trace the panel stub used to capture.
        return {
          matched: true,
          value: {
            createChatApplication: (ports: { registry: unknown }) => ({ registry: ports.registry, service: {
              attach() {},
              aggregateDeps: () => ({}),
              startConversation: async () => ({ status: "started", chatId: "stub" }),
              openSession: async (ref: { agentName: string; cwd: string; sessionId: string }) => {
                openSessionRequests.push(ref);
                return { status: "opened", chatId: "stub" };
              },
              submitPrompt: async () => ({ status: "sent", chatId: "stub", firstPrompt: false }),
              closeConversation: async (chatId: string) => ({ status: "closed", chatId }),
            } }),
          },
        };
      }
      if (request === "./vscode/panel.js") {
        return {
          matched: true,
          value: {
            PANEL_VIEW_ID: "schaltpult.chat.view",
            createPanel: () => ({
              overviewPort: {
                        subscribe: () => () => undefined,
                        snapshot: () => ({ overviewRev: 0, selection: { t: "none" }, cards: [], counts: { open: 0 } }),
                        openChatIds: () => [],
                        restartOfferedChatIds: () => [],
                        childIdsByChat: () => ({}),
                        childIntents: {
                          select: () => undefined,
                          toggleExpand: () => undefined,
                          toggleIdleGroup: () => undefined,
                          cancel: () => undefined,
                        },
                        actions: {
                          start: () => undefined,
                          find: () => undefined,
                          nextInput: () => undefined,
                          rename: () => undefined,
                          cancelTurn: () => undefined,
                          restartRequest: () => undefined,
                          closeRequest: () => undefined,
                          closeConfirm: () => undefined,
                          closeCancel: () => undefined,
                        },
                      },
              overview: {
                subscribe: () => () => undefined,
                snapshot: () => ({ overviewRev: 0, selection: { t: "none" }, cards: [], counts: { open: 0 } }),
                openChatIds: () => [],
              },
              onAuthFlowChange() {},
              requestConsent: (name: string) => consentRequests.push(name),
              presentOpenSessionOutcome() {},
              activateChat: () => {
                counts.focus += 1;
              },
              onAgentsConfigChanged() {},
              flushMessageDismissals: async () => undefined,
              location: { reveal: async () => undefined, latch() {}, openInEditor: async () => undefined, moveToSidebar: async () => undefined },
              // 4G: the real handle routes these to the bar or a native notification;
              // this harness records the sentence the user would see.
              notify: (code: MessageCode, params?: unknown) => {
                probe.windowMessages.push((messageText as (c: MessageCode, p?: unknown) => string)(code, params));
              },
              reportFailure: (failure: Failure) => {
                probe.windowMessages.push(failureText(failure));
              },
            }),
          },
        };
      }
      return { matched: false };
    },
  });

  const activate = (): void => {
    loaded.activate(context);
    const webviewProvider = probe.webviewProvider;
    assert.ok(webviewProvider, "activate() must register the agents webview view");
    const fakeView = {
      visible: true,
      webview: {
        options: {},
        html: "",
        asWebviewUri: (u: unknown) => u,
        postMessage: (m: { t?: string; snapshot?: WebviewSnapshot }) => {
          if (m?.t === "agents" && m.snapshot) {
            // The resolve-time replay mirrors the old adapter's observational
            // model (no invalidation); later pushes are refresh invalidations.
            queries.recordSnapshot(m.snapshot);
          }
          return Promise.resolve(true);
        },
        onDidReceiveMessage: (fn: (raw: unknown) => void) => {
          sendIntent = fn;
          return { dispose(): void {} };
        },
      },
      onDidDispose: () => ({ dispose(): void {} }),
      onDidChangeVisibility: () => ({ dispose(): void {} }),
    };
    webviewProvider.resolveWebviewView(fakeView, { state: {} }, undefined);
    assert.ok(sendIntent, "resolveWebviewView must wire the intent handler");
  };

  const deactivate = async (): Promise<void> => {
    await loaded.deactivate();
  };

  return {
    activate,
    deactivate,
    get provider() {
      return queries.provider;
    },
    commands: probe.commands,
    executedCommands: probe.executedCommands,
    readRoot: queries.readRoot,
    readChildren: queries.readChildren,
    fireExpand: (element) => {
      queries.fireExpand(element, (raw) => sendIntent?.(raw));
    },
    fireCollapse: (element) => {
      queries.fireCollapse(element, (raw) => sendIntent?.(raw));
    },
    turn: queries.turn,
    drainWorkbench: queries.drainWorkbench,
    pendingRefreshes: queries.pendingRefreshes,
    counts,
    cursors: fake.cursors,
    killLog: fake.killLog,
    forceLog: fake.forceLog,
    closeLog: fake.closeLog,
    listConnLog: fake.listConnLog,
    greetingCount: () => {
      const greeting = `${agentName} 1.2.3 · ACP v1`;
      return probe.logs.filter((l) =>
        /^\S+ \[(?:error|warn|info|debug)\] /.test(l) && l.endsWith(`] ${greeting}`)).length;
    },
    logs: probe.logs,
    agentIcons: queries.agentIcons,
    store,
    authRequests: fake.authRequests,
    listCwds: fake.listCwds,
    consentRequests,
    setSetting: probe.setSetting,
    fireConfiguration: probe.fireConfiguration,
    setWorkspaceFolders: probe.setWorkspaceFolders,
    setAgentDefinitionCommand: probe.setAgentDefinitionCommand,
    grantConsent: (name, launchTuple) => {
      assert.ok(consentStore, "activate() must create the real consent store");
      consentStore.grant(name, launchTuple);
    },
    chatInitialize: (name, init) => {
      const hook = loaded.module?.__chatInitializeForTest?.();
      assert.ok(hook, "activate() must publish the chat-initialize hook");
      return hook(name, { initialize: async () => init });
    },
    openSessionRequests,
    gateChecks,
    receiveIntent: (raw) => {
      assert.ok(sendIntent, "resolveWebviewView must wire the intent handler");
      sendIntent(raw);
    },
    markSessionOpen: (ref) => {
      openSessionRefs.push({ ...ref, chatId: `open:${ref.agentName}:${ref.cwd}:${ref.sessionId}` });
    },
    quickPicks: probe.quickPicks,
    windowMessages: probe.windowMessages,
    terminalLaunches: probe.terminalLaunches,
    terminalShows: probe.terminalShows,
    closeTerminal: probe.closeTerminal,
    cwd,
    agentName,
  };
}
