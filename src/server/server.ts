import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { randomBytes } from "node:crypto";
import { runtimeTagOf } from "../application/byteOwnership.js";
import { RUNTIME_TAG_HEADER } from "../wire/resetPhrase.js";
import { BUILD_ID, BUILD_ID_HEADER } from "../wire/buildId.js";
import { createRuntimeAuthorization, type AuthHandoff } from "./auth.js";
import { type AuthCredential } from "./authFile.js";
import { createLoginThrottle } from "./passwordLogin.js";
import { authorize, type Access } from "./authorize.js";
import { basename, dirname, join } from "node:path";
import { createViewChannel } from "./channel.js";
import { createProjectRuntimes, createShutdownCoordinator } from "./projects.js";
import { openSessionIdsOf } from "../sessionTree/model.js";
import { createProjectCatalog } from "./projectCatalog.js";
import { resolveStateDir } from "../util/stateDir.js";
import { newLocalKey, type LocalServerRecord } from "../util/localServer.js";
import { announceLocalServer } from "./localServerRecord.js";
import { lockStateDir } from "./stateDirLock.js";
import { drainStartedWrites, latchWritesUnder, type StateDirInput } from "../storage/atomicDocumentFile.js";
import { createServerReset, resetLatchDirs, resetTargets } from "./resetAll.js";
import { defaultConfigPath } from "./config.js";
import { createConfigurationStore } from "./configurationStore.js";
import { createSettingsStore, settingsPathFor, type SettingsMutationResult } from "./settingsStore.js";
import { createSettingsWiring } from "./settingsWiring.js";
import { createStandaloneReportFor } from "./standaloneReportFor.js";
import { createModelFavoritesStore } from "./modelFavoritesStore.js";
import { createPermissionRulesStore } from "./permissionRulesStore.js";
import { createSavedPromptsStore } from "./savedPromptsStore.js";
import { createMessageDismissalsStore } from "./messageDismissalsStore.js";
import { createProjectMessageCenters } from "./messageCenters.js";
import { createHistoryDocuments } from "./historyDocuments.js";
import { isSettingsKey, resolveEffectiveSettings, type EffectiveSettings } from "./settings.js";
import { createConsentFile } from "./consentFile.js";
import { createAgentDefinitionResolver } from "./agentDefinitions.js";
import { createProjectEvents } from "./projectEvents.js";
import { entryFor } from "../discovery/catalog.js";
import { createStandalonePorts, type BrowserElicitationSupport } from "./standalonePorts.js";
import { createDiscoveryOperations } from "./discoveryOperations.js";
import { reconcileCompleteSweep } from "../discovery/discoveryReconcile.js";
import { createStandaloneAuthFlow } from "./standaloneAuth.js";
import { syncAuthMessage } from "../messages/cardMessages.js";
import { createConfigurationBroadcast } from "./configurationBroadcast.js";
import { watchConfigFile, type ConfigFileChange } from "./configFileWatch.js";
import type { SettingsChannelDeps } from "./channelDeps.js";
import { resolveMessageSink } from "./messageSinks.js";
import { createAgentInfoStore } from "../discovery/agentInfoStore.js";
import { warmShellEnv } from "../connection/spawn.js";
import { errorMessage } from "../util/errorMessage.js";
import { isAuthIntent } from "../util/errors.js";
import { agentProtocolFingerprint } from "../protocol/negotiate.js";
import { createProjectRoutes, type RouteHandler } from "./projectRoutes.js";
import { createGitView } from "./gitView.js";
import { createWorktreeManager } from "./worktreeManager.js";
import { createStaticRoutes } from "./staticRoutes.js";
import { createAuthRoutes } from "./authRoutes.js";
import { createLevelledLog } from "../util/log.js";
import { sessionCookieName } from "./sessionCookie.js";
import { createRefusedAddressLog } from "./refusedAddressLog.js";
import { httpOrigin, isWildcardHost } from "../util/bindAddress.js";
import { isLoopbackHost } from "../util/loopback.js";
import type { SessionLoginMethod } from "../wire/sessionProbe.js";
import { INVALID_REQUEST_BODY } from "./requestBody.js";
import { runtimeLabel } from "../util/runtime.js";

export type ConfigSource = { kind: "default" } | { kind: "path"; path: string };
export interface ServerOptions {
  port: number;
  /** Bind address; default loopback-only. A non-loopback host (e.g.
   * `0.0.0.0`) exposes the server to the network and relaxes the Host-header
   * check to a port match — the caller opted in, and the client-facing
   * address cannot be enumerated. */
  host?: string;
  config: ConfigSource;
  clientVersion?: string;
  stateDir?: StateDirInput;
  /** Injectable capability seam: the browser evidence entry passes
   * the enabled matrix at construction while the shipped literal stays frozen. */
  support?: BrowserElicitationSupport;
  /** The built browser bundle path. The shipped server serves its own
   * emitted bundle; the test-only probe points at `dist/webapp/main.js`. */
  webappMainPath?: string;
  /** The build this server names to its clients; a test seam. */
  buildId?: string;
  /** Clone ticket lifetime — the test/evidence seam.
   * Default 60 s (RESEARCH §2.1). */
  cloneTicketTtlMs?: number;
  /** The exact session/prompt frame budget — the test/evidence
   * seam. Default 32 MiB (`MAX_PROMPT_FRAME_BYTES`). */
  maxPromptFrameBytes?: number;
  /** The one-turn host read between an attach command's
   * pending frame and its acceptance — the test/evidence seam. */
  uploadYield?: () => Promise<void>;
  /** A restarted process reuses the previous bootstrap token (and session) so open
   * tabs reconnect without re-entering anything. In memory only. */
  authHandoff?: AuthHandoff;
  /** Validated auth-file content: enables password sign-in (loginMethods, password route). */
  credential?: AuthCredential;
  /** Test clock seam for the login failure throttle. */
  now?: () => number;
  /** Rebind retry window for a restarted process (EADDRINUSE only). */
  listenRetryMs?: number;
  /** Let clients of the same user find and join this server through its state directory. */
  announceLocal?: boolean;
  /** Reset-all process hooks (the standalone entry supplies them). Absent: the
   * reset runs, then `restart` fails and the server is reported stopped. */
  resetHooks?: {
    restart(): Promise<void>;
    stop(reason: string): void;
  };
}

function createStandaloneLog() {
  return createLevelledLog({ write: line => console.error(line), level: "info", now: () => new Date() });
}

/** The HTTP server handle with its composition seams (not an HTTP surface). */
export type StandaloneServer = Server & {
  /** Host log; composition seam (also seeds the one-time env fallback debug line). */
  log: ReturnType<typeof createStandaloneLog>;
  bootstrapToken: string;
  disposeChannels: () => void;
  /** Notice edits of agents.json and settings.json until the server closes. */
  watchConfigFiles: () => void;
  shutdown: () => Promise<Awaited<ReturnType<ReturnType<typeof createShutdownCoordinator>>>>;
  /** Composition seams for integration tests; not an HTTP surface. */
  projects: ReturnType<typeof createProjectRuntimes>;
  agentDefinitions: ReturnType<typeof createAgentDefinitionResolver>;
  settings: ReturnType<typeof createSettingsStore>;
  consent: ReturnType<typeof createConsentFile>;
  modelFavorites: ReturnType<typeof createModelFavoritesStore>;
  historyDocuments: ReturnType<typeof createHistoryDocuments>;
  projectEvents: ReturnType<typeof createProjectEvents>;
  /** Reset-all controller seam (tests); the only entry is the wire intent. */
  reset: ReturnType<typeof createServerReset>;
  /** In-memory auth state for the restart handoff; never logged. */
  authHandoff: () => AuthHandoff;
  /** Accept clients that prove they can read this record. */
  admitLocal: (record: LocalServerRecord) => void;
  messageCenters: ReturnType<typeof createProjectMessageCenters>;
  messageDismissals: ReturnType<typeof createMessageDismissalsStore>;
  agentInfo: ReturnType<typeof createAgentInfoStore>;
};

export function createStandaloneServer(options: Pick<ServerOptions, "host" | "config" | "clientVersion" | "stateDir" | "support" | "webappMainPath" | "buildId" | "cloneTicketTtlMs" | "maxPromptFrameBytes" | "uploadYield" | "authHandoff" | "credential" | "now" | "resetHooks"> = { config: { kind: "default" } }): StandaloneServer {
  const credential = options.credential ?? options.authHandoff?.credential;
  // The state root is resolved once and shared by every store.
  const stateDir = options.stateDir ?? resolveStateDir(process.env);
  const auth = createRuntimeAuthorization(options.authHandoff, credential, undefined, { cookieName: sessionCookieName(stateDir) });
  const loginThrottle = createLoginThrottle(options.now ?? Date.now);
  const loginMethods = (): SessionLoginMethod[] => credential === undefined ? [] : ["password"];
  const bindHost = options.host ?? "127.0.0.1";
  const networkExposed = !isLoopbackHost(bindHost);
  const configPath = options.config.kind === "path" ? options.config.path : defaultConfigPath();
  // The global behavioral settings live beside agents.json in the
  // config directory — a different root from the state dir below.
  const settingsPath = settingsPathFor(configPath);
  // One process-wide levelled log over stderr; starts at info before settings load.
  const log = createStandaloneLog();
  const catalog = createProjectCatalog({ stateDir, log });
  const configuration = createConfigurationStore({ stateDir, log });
  const agentDefinitions = createAgentDefinitionResolver({ configPath, configuration, log });
  const settingsWiring = createSettingsWiring({ log, settings: () => settings });
  const settings = createSettingsStore({
    configDir: dirname(settingsPath),
    log,
    onRefreshDiagnostics: diagnostics => settingsWiring.onRefreshDiagnostics(diagnostics),
  });
  // The one durable per-project favorites document.
  const modelFavorites = createModelFavoritesStore({ stateDir, log });
  // Saved message dismissals (key + episode + expiry); sticky messages themselves
  // are rebuilt from host state and never saved.
  const messageDismissals = createMessageDismissalsStore({ stateDir, log });
  const savedPrompts = createSavedPromptsStore({ stateDir });
  const permissionRules = createPermissionRulesStore({ stateDir, log });
  // The three project-keyed history/capability/options documents.
  const historyDocuments = createHistoryDocuments({
    stateDir,
    log,
    fingerprintFor: (projectId, agentName) => {
      const entry = entryFor(agentDefinitions.forSpawn(projectId), agentName);
      return entry === undefined ? undefined : agentProtocolFingerprint(entry.agentDefinition);
    },
    savesPrompts: projectId => resolveSettings(projectId).promptHistory.value === "save",
    keepsUnsent: projectId => resolveSettings(projectId).keepUnsent.value === "save",
  });
  // One pure resolver over the two durable layers.
  const resolveSettings = (projectId: string | undefined): EffectiveSettings => resolveEffectiveSettings({
    global: settings.current(),
    project: projectId === undefined ? {} : configuration.settingsFor(projectId),
  });
  // Kick the durable load immediately; startStandalone awaits it before listen.
  void agentDefinitions.load();
  void settings.load().then(() => { settingsWiring.applyStoredLogLevel(); });
  void modelFavorites.load();
  void messageDismissals.load();
  // A setting edited by hand while no server ran applies at the start.
  void Promise.all([historyDocuments.load(), settings.load(), configuration.load()]).then(() => historyDocuments.applyPromptSetting());
  // Consent is loaded once, before listen; every runtime's store is a
  // view over the same committed document, so neither the channel nor the
  // service can observe a partially loaded grant set.
  const consent = createConsentFile({ stateDir, log });
  // One broadcast hub per server — accepted mutations reach every tab
  // bound to the same project and no other.
  const projectEvents = createProjectEvents();
  // One host MessageCenter per project, broadcasting through the same hub.
  const messageCenters = createProjectMessageCenters({ projectEvents, dismissals: messageDismissals, log });
  void consent.load();
  // One server-wide in-memory agentInfo mirror, updated by the
  // chat (and, once wired, discovery) initialize path. Never persisted.
  const agentInfo = createAgentInfoStore();
  // One opaque runtime identity per server start. Submission identity
  // and the authorized frame carry it; it is never accepted from a request.
  // Created before the runtimes so each byte store derives its
  // one-way tag from it — an id of a previous start is old-runtime from the id
  // shape alone.
  const runtimeId = randomBytes(16).toString("base64url");
  const clientVersion = options.clientVersion ?? "0.0.0-unknown";
  const ports = createStandalonePorts({
    permissionRules,
    log,
    clientVersion,
    agentInfo,
    messages: messageCenters,
    ...(options.support === undefined ? {} : { support: options.support }),
    settings: { effective: projectId => resolveSettings(projectId) },
    // A successful initialize and every captured options/commands view
    // write the project's document slices.
    sessionFacts: {
      initialized: (projectId, agentName, capabilities) =>
        historyDocuments.forProject(projectId).capabilities.update(agentName, capabilities),
      sessionOptions: (projectId, agentName, view, spawnedFingerprint) =>
        historyDocuments.forProject(projectId).options.update(agentName, view, spawnedFingerprint),
      sessionCommands: (projectId, agentName, commands) =>
        historyDocuments.forProject(projectId).commands.update(agentName, commands),
    },
    // The same per-project capability document holds the negotiated
    // protocol version; chat and discovery negotiation write it.
    protocolVersions: projectId => historyDocuments.forProject(projectId).capabilities,
  });
  // Each project runtime owns its discovery registry; the
  // composition root supplies the shared diagnostics/traffic/agentInfo/ownership
  // and the runtime's OWN consent store (the tuple).
  const projects = createProjectRuntimes(catalog, {
    runtimeId,
    messages: messageCenters,
    catalogFor: projectId => agentDefinitions.forSpawn(projectId),
    consent: projectId => consent.store(projectId),
    documentsFor: projectId => historyDocuments.forProject(projectId),
    // One sign-in flow per project runtime — never per
    // view, connection or socket.
    authFor: projectId => {
      const flow = createStandaloneAuthFlow({ isAuthIntent, log });
      // The sign-in headline follows the flow of every chat of the project, whichever tab
      // shows it (4D); a retired flow (undefined) withdraws it.
      const sink = resolveMessageSink(messageCenters, projects, projectId)!;
      flow.subscribe((chatId, description) => syncAuthMessage(sink, chatId, description === undefined
        ? undefined
        : { state: description.state, ...(description.failure !== undefined ? { failure: description.failure } : {}) }));
      return flow;
    },
    discoveryFor: (projectId, canonicalDir, projectConsent) => createDiscoveryOperations({
      projectId,
      canonicalDir,
      catalog: () => agentDefinitions.forSpawn(projectId),
      hasConsent: (agentName, launchTuple) => projectConsent.has(agentName, launchTuple),
      diagnostics: ports.diagnostics,
      traffic: ports.traffic,
      agentInfo,
      clientVersion,
      ownership: ports.ownership,
      // Discovery negotiation shares the chat cache.
      protocolVersions: historyDocuments.forProject(projectId).capabilities,
      // A discovery initialize refreshes the same capability cache a
      // chat initialize writes; a complete sweep prunes this project's local
      // metadata with its open sessions protected.
      onInitialized: (agentName, capabilities) =>
        historyDocuments.forProject(projectId).capabilities.update(agentName, capabilities),
      // The notifying reconcile: a pruned row re-projects every bound tab.
      onComplete: input => reconcileCompleteSweep({
        history: historyDocuments.forProject(projectId),
        agentName: input.agentName,
        cwd: input.cwd,
        rows: input.rows,
        openSessionIds: openSessionIdsOf(projects.get(projectId)?.application()?.registry, input.agentName, input.cwd),
      }),
      log,
    }),
  });
  /** Server facts always; project facts only when named. */
  const reportFor = createStandaloneReportFor({ log, clientVersion, agentDefinitions, historyDocuments, configuration, agentInfo });
  // Fonts are emitted next to the browser bundle, so they resolve from the
  // directory of whichever main.js this server serves (shipped or test seam).
  const webappDir = options.webappMainPath === undefined ? join(__dirname, "../webapp") : dirname(options.webappMainPath);
  // Exact routes by `METHOD pathname`; each row carries its required access
  // and handler together. The regex project reads stay explicit in
  // handleRequest, in their original order.
  const git = {
    approved: (projectId: string) => consent.store(projectId).grants().length > 0,
    note: (projectId: string, text: string) => { ports.diagnostics.record(projectId, { kind: "lifecycle", outcome: text }); },
  };
  const gitView = createGitView(git);
  const worktrees = createWorktreeManager(git);
  const projectRoutes = createProjectRoutes({ catalog, projects, historyDocuments, agentDefinitions, gitView, worktrees });
  const staticRoutes = createStaticRoutes({
    webappDir,
    ...(options.webappMainPath === undefined ? {} : { webappMainPath: options.webappMainPath }),
  });
  const authRoutes = createAuthRoutes({
    auth,
    ...(credential === undefined ? {} : { credential }),
    bindHost,
    loginMethods,
    loginThrottle,
    // `channel` is constructed below; the handler only runs after listen.
    revokeChannels: () => channel.revoke(),
  });
  const routes: Record<string, { access: Access; handler: RouteHandler }> = { ...staticRoutes, ...authRoutes.routes };
  for (const [route, handler] of Object.entries(projectRoutes.routes)) {
    routes[route] = { access: "session", handler };
  }
  const buildId = options.buildId ?? BUILD_ID;
  const refusedAddress = createRefusedAddressLog({
    log,
    networkExposed,
    ...(credential?.allowedHosts === undefined ? {} : { allowedHosts: credential.allowedHosts }),
    ...(credential?.publicOrigins === undefined ? {} : { publicOrigins: credential.publicOrigins }),
  });
  const handleRequest = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    // Names this process so a tab can tell a restarted server from the dying one.
    res.setHeader(RUNTIME_TAG_HEADER, runtimeTagOf(runtimeId));
    if (buildId !== undefined) res.setHeader(BUILD_ID_HEADER, buildId);
    const url = req.url ?? "/";
    // Routing matches the pathname only; a query string is never a route.
    const pathname = url.split("?")[0];
    const route = `${req.method} ${pathname}`;
    // The three project reads; the regex lookup stays explicit here.
    const projectRead = projectRoutes.projectReads
      .map(entry => ({ entry, match: entry.pattern.exec(pathname) }))
      .find(candidate => candidate.match !== null);
    const entry = routes[route];
    const access = entry?.access;
    const send = (status: number, body: string, type = "application/json") => { res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store" }); res.end(body); };
    if (entry === undefined && projectRead === undefined) { send(404, '{"error":"not found"}'); return; }
    const address = server.address();
    if (!address || typeof address === "string") { send(403, '{"error":"forbidden"}'); return; }
    const verdict = authorize(req, address.port, access ?? "session", auth, networkExposed, credential?.allowedHosts, credential?.publicOrigins);
    if (verdict === 403) refusedAddress(req, address.port);
    if (verdict !== 200) { send(verdict, verdict === 401 ? '{"error":"unauthorized"}' : '{"error":"forbidden"}'); return; }
    if (entry !== undefined) { await entry.handler({ req, res, send }); return; }
    // The project reads below.
    if (req.method !== "GET") { res.setHeader("Allow", "GET"); send(405, '{"error":"method not allowed"}'); return; }
    await projectRead!.entry.handler({ req, res, send }, projectRead!.match![1]!);
    return;
  };
  // Node ignores the promise an async request listener returns. A client that
  // aborts a body read would otherwise reject that promise unhandled and exit
  // the process: every project, agent and turn dies with it.
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    if (log.debugEnabled?.() === true) {
      const startedAt = Date.now();
      // The path only: a query can carry a ticket. Long non-id segments are masked.
      const path = (req.url ?? "").split("?")[0]!.split("/")
        .map(part => part.length > 40 || !/^[\w.@-]*$/.test(part) ? "…" : part).join("/");
      res.once("close", () => log.debug(`http: ${req.method} ${path} -> ${res.statusCode} in ${Date.now() - startedAt}ms`));
    }
    handleRequest(req, res).catch(error => {
      log.error(`server: request failed (${errorMessage(error)})`);
      try {
        if (!res.headersSent) {
          res.writeHead(400, { "Content-Type": "application/json", "Cache-Control": "no-store" });
          res.end(INVALID_REQUEST_BODY);
        } else {
          res.destroy();
        }
      } catch {
        res.destroy();
      }
    });
  });
  server.on("listening", () => {
    const address = server.address();
    log.info(`server: listening (schaltpult ${clientVersion}, host=${bindHost}, port=${typeof address === "object" && address !== null ? address.port : "?"}, runtime=${runtimeLabel()}, platform=${process.platform}-${process.arch}, log level=${log.level()})`);
    log.debug(`server: config=${configPath}`);
  });
  // Reset-all (10.6): latch -> drain -> quiesce (no store flush) -> delete -> broadcast -> restart.
  const reset = createServerReset({
    targets: resetTargets(configPath, stateDir),
    latch: () => latchWritesUnder(resetLatchDirs(configPath, stateDir)),
    drain: () => drainStartedWrites(),
    // Agents and discovery retire through the normal shutdown coordinator; the stores
    // are latched, so nothing is flushed back (historyDocuments.flush is skipped).
    quiesce: async () => { await coordinator(); },
    broadcast: (origin, outcome) => channel.broadcastReset(origin, outcome),
    restart: () => options.resetHooks?.restart() ?? Promise.reject(new Error("no restart hook")),
    stop: reason => options.resetHooks?.stop(reason),
    log,
  });
  function routeSettingMutation(
    scope: "global" | "project",
    globalRun: () => Promise<SettingsMutationResult>,
    projectRun: () => Promise<SettingsMutationResult>,
  ): Promise<SettingsMutationResult> {
    if (scope === "global") {
      return globalRun().then((result) => {
        settingsWiring.completeGlobalMutation();
        return result;
      });
    }
    return projectRun();
  }
  const settingsDeps: SettingsChannelDeps = {
    resolve: projectId => resolveSettings(projectId),
    save: request => routeSettingMutation(
      request.scope,
      () => settings.save({ key: request.key, value: request.value, expectedRevision: request.expectedRevision }),
      () => configuration.saveSetting({
        projectId: request.projectId,
        key: request.key,
        value: request.value,
        expectedRevision: request.expectedRevision,
      }),
    ),
    remove: request => routeSettingMutation(
      request.scope,
      () => settings.remove({ key: request.key, expectedRevision: request.expectedRevision }),
      () => configuration.removeSetting({
        projectId: request.projectId,
        key: request.key,
        expectedRevision: request.expectedRevision,
      }),
    ),
    refreshInactivity: projectId => {
      ports.refreshInactivity(projectId);
      historyDocuments.applyPromptSetting();
    },
  };
  const channel = createViewChannel(server, auth, {
    reset,
    projects,
    ports,
    runtimeId,
    networkExposed,
    refusedAddress,
    ...(credential?.allowedHosts === undefined ? {} : { allowedHosts: credential.allowedHosts }),
    ...(credential?.publicOrigins === undefined ? {} : { publicOrigins: credential.publicOrigins }),
    catalogFor: projectId => agentDefinitions.forSpawn(projectId),
    saveAgentDefinition: request => agentDefinitions.save(request),
    removeAgentDefinition: request => agentDefinitions.remove(request),
    snapshotFor: projectId => agentDefinitions.snapshot(projectId),
    statusFor: () => agentDefinitions.diagnostics(),
    allProjectIds: () => consent.projectIds(),
    consentFor: projectId => consent.store(projectId),
    projectEvents,
    messages: messageCenters,
    modelFavorites,
    savedPrompts,
    permissionRules,
    settings: settingsDeps,
    reportFor,
    ...(options.cloneTicketTtlMs === undefined ? {} : { cloneTicketTtlMs: options.cloneTicketTtlMs }),
    ...(options.maxPromptFrameBytes === undefined ? {} : { maxPromptFrameBytes: options.maxPromptFrameBytes }),
    ...(options.uploadYield === undefined ? {} : { uploadYield: options.uploadYield }),
    log,
  });
  server.on("close", () => channel.dispose());
  // An edit by hand counts at once, like a save from a client: for the next
  // chat, and in every open view. Open chats keep their connection.
  const broadcast = createConfigurationBroadcast({
    deps: {
      projects,
      projectEvents,
      snapshotFor: projectId => agentDefinitions.snapshot(projectId),
      settings: settingsDeps,
      allProjectIds: () => consent.projectIds(),
    },
    conn: { boundProjectId: undefined },
    postAgents: () => {},
    runSafely: (label, work) => void work.catch(error => log.error(`server: ${label} failed (${errorMessage(error)})`)),
  });
  function announceFileChange(path: string, change: ConfigFileChange): void {
    const file = basename(path);
    if (change.changed.length > 0) log.info(`config: ${file} changed (${change.changed.join(", ")})`);
    if (change.problems === undefined) return;
    // The detail may quote the file, so it goes to clients only.
    if (change.problems.length > 0) log.warn(`config: ${file} has an error`);
    const key = `config-file:${file}`;
    for (const projectId of new Set([...projectEvents.projectIds(), ...projects.all().map(project => project.projectId)])) {
      const center = messageCenters.forProject(projectId);
      center.clear(key);
      if (change.problems.length === 0) continue;
      center.raise("configuration.file-problem", { kind: "project", projectId }, { file }, {
        key,
        // A dismissed problem says nothing about the next one.
        episode: Date.now(),
        detail: change.problems.join("\n"),
      });
    }
  }
  async function rereadAgentDefinitions(): Promise<void> {
    const change = await agentDefinitions.agentDefinitionFile.reread();
    announceFileChange(configPath, change);
    if (change.changed.length === 0) return;
    broadcast.publishEffectiveEverywhere(change.changed);
    for (const projectId of projectEvents.projectIds()) projectEvents.publish(projectId, { t: "agents/changed", projectId });
  }
  async function rereadSettings(): Promise<void> {
    const change = await settings.reread();
    settingsWiring.completeGlobalMutation();
    announceFileChange(settingsPath, change);
    const changed = change.changed.filter(isSettingsKey);
    if (changed.length > 0) broadcast.publishSettingsEverywhere(changed);
  }
  const watchConfigFiles = (): void => {
    const rereads: [string, () => Promise<void>][] = [[configPath, rereadAgentDefinitions], [settingsPath, rereadSettings]];
    for (const [path, reread] of rereads) {
      server.once("close", watchConfigFile(path, () => {
        void reread().catch(error => log.error(`config: reading ${path} again failed (${errorMessage(error)})`));
      }));
    }
  };
  const coordinator = createShutdownCoordinator({ ownership: ports.ownership, units: () => projects.all(), log });
  // One published shutdown: channels drop first (no new commands), then every
  // acquired owner across every project is drained to a truthful result.
  // After every runtime settled, await the document queues so the last
  // debounced history write is durable before shutdown resolves.
  const shutdown = () => {
    // Before anything stops: drafts and queues as they are now.
    for (const project of projects.all()) void project.stores().unsent.close();
    channel.dispose();
    return coordinator().then(async (result) => {
      // Chats still record activity while they close, after their runtime's own
      // flush: write what that left pending (a clean store writes nothing).
      await Promise.all(projects.all().map(project => project.stores().flush()));
      await historyDocuments.flush();
      for (const flushed of await Promise.allSettled([messageDismissals.flush(), savedPrompts.flush(), permissionRules.flush()])) {
        if (flushed.status === "rejected") log.error(`server: a flush at shutdown failed: ${errorMessage(flushed.reason)}`);
      }
      return result;
    });
  };
  return Object.assign(server, {
    /** Host log; composition seam (also seeds the one-time env fallback debug line). */
    log,
    bootstrapToken: auth.bootstrapToken,
    disposeChannels: channel.dispose,
    /** Notice edits of agents.json and settings.json until the server closes. */
    watchConfigFiles,
    shutdown,
    // Composition seams for integration tests; not an HTTP surface.
    projects,
    agentDefinitions,
    /** Composition seam for settings persistence; not an HTTP surface. */
    settings,
    /** Composition seam for durability tests; not an HTTP surface. */
    consent,
    /** Composition seam for favorites durability/restart tests. */
    modelFavorites,
    /** Composition seam for history-document persistence/restart tests. */
    historyDocuments,
    /** Broadcast hub seam; not an HTTP surface. */
    projectEvents,
    /** Reset-all controller seam (tests); the only entry is the wire intent. */
    reset,
    /** In-memory auth state for the restart handoff; never logged. */
    authHandoff: () => auth.handoff(),
    /** Accept clients that prove they can read this record. */
    admitLocal: authRoutes.admitLocal,
    /** The per-project host MessageCenters; producers raise through it (3A: tests only). */
    messageCenters,
    /** Saved dismissals seam for restart tests; not an HTTP surface. */
    messageDismissals,
    /** The in-memory agentInfo mirror seam; not an HTTP surface. */
    agentInfo,
  });
}
export async function startStandalone(input: ServerOptions) {
  // `--host [::1]` and `::1` are the same bind address; listen() takes the bare form.
  const options = input.host === undefined ? input : { ...input, host: input.host.replace(/^\[(.*)\]$/, "$1") };
  const stateDir: StateDirInput = options.stateDir ?? resolveStateDir(process.env);
  // Before any store loads or writes: what it reads must stay true until it writes.
  const unlock = await lockStateDir(stateDir, createStandaloneLog());
  let released = false;
  const releaseLock = (): void => { if (released) return; released = true; unlock(); };
  try {
    const server = createStandaloneServer(options);
    return await startLocked(options, server, stateDir, releaseLock);
  } catch (error) {
    releaseLock();
    throw error;
  }
}

async function startLocked(
  options: ServerOptions,
  server: ReturnType<typeof createStandaloneServer>,
  stateDir: StateDirInput,
  releaseLock: () => void,
) {
  // Warm the login-shell env before listen so the
  // first report never pays the synchronous 5 s PATH probe.
  await Promise.all([server.agentDefinitions.load(), server.settings.load(), server.consent.load(), server.modelFavorites.load(), server.messageDismissals.load(), server.historyDocuments.load(), warmShellEnv(server.log)]);
  // A restarted process rebinds the previous port: retry on EADDRINUSE while the old
  // listener is still being torn down.
  const retryDeadline = Date.now() + (options.listenRetryMs ?? 0);
  for (;;) {
    try {
      await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(options.port, options.host ?? "127.0.0.1", () => { server.off("error", reject); resolve(); }); });
      break;
    } catch (error) {
      server.removeAllListeners("error");
      if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE" || Date.now() >= retryDeadline) throw error;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  let withdraw = async (): Promise<void> => {};
  const dispose = async (): Promise<void> => {
    try {
      await withdraw();
      await new Promise<void>((resolve, reject) => { server.disposeChannels(); server.closeAllConnections(); server.close(err => err ? reject(err) : resolve()); });
    } finally {
      releaseLock();
    }
  };
  try {
    server.watchConfigFiles();
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("listener unavailable");
    const urlHost = options.host === undefined || isWildcardHost(options.host) ? "127.0.0.1" : options.host;
    const origin = httpOrigin(urlHost, address.port);
    if (options.announceLocal === true) {
      const record = { origin, key: newLocalKey(), pid: process.pid };
      server.admitLocal(record);
      const announcement = await announceLocalServer(stateDir, record);
      withdraw = announcement.withdraw;
      if (announcement.warning !== undefined) server.log.warn(`server: ${announcement.warning}`);
    }
    return {
      server,
      url: `${origin}/#${server.bootstrapToken}`,
      dispose,
    };
  } catch (error) {
    await dispose().catch((cleanupError: unknown) => {
      server.log.error(`server: cleanup after a failed start failed (${errorMessage(cleanupError)})`);
    });
    throw error;
  }
}
