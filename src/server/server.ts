import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { randomBytes } from "node:crypto";
import { runtimeTagOf } from "../application/byteOwnership.js";
import { RUNTIME_TAG_HEADER } from "../wire/resetPhrase.js";
import { createRuntimeAuthorization, LINK_TOKEN_MS, type AuthHandoff } from "./auth.js";
import { SESSION_LINK_PATH, type SessionLinkBody } from "../wire/sessionLink.js";
import { verifyCredential, type AuthCredential } from "./authFile.js";
import { createLoginThrottle, throttleClientOf, parsePasswordLoginBody } from "./passwordLogin.js";
import { authorize, type Access } from "./authorize.js";
import { readFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { createViewChannel } from "./channel.js";
import { createProjectRuntimes, createShutdownCoordinator } from "./projects.js";
import { openSessionIdsOf } from "../sessionTree/model.js";
import { createProjectCatalog } from "./projectCatalog.js";
import { resolveStateDir } from "../util/stateDir.js";
import { answerLocalSignIn, LOCAL_SIGN_IN_PATH, newLocalKey, type LocalServerRecord } from "../util/localServer.js";
import { announceLocalServer } from "./localServerRecord.js";
import { lockStateDir } from "./stateDirLock.js";
import { drainStartedWrites, latchWritesUnder, type StateDirInput } from "./agentDefinitionStoreSupport.js";
import { createServerReset, resetLatchDirs, resetTargets } from "./resetAll.js";
import { defaultConfigPath } from "./config.js";
import { createConfigurationStore } from "./configurationStore.js";
import { createSettingsStore, settingsPathFor } from "./settingsStore.js";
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
import { createProjectEvents, toManagementSnapshot } from "./projectEvents.js";
import { advertisedOptionsField } from "./advertisedOptions.js";
import { readGitHead } from "./gitBranch.js";
import { toCatalogEntry } from "../discovery/catalog.js";
import { createStandalonePorts, type BrowserElicitationSupport } from "./standalonePorts.js";
import { createDiscoveryOperations } from "./discoveryOperations.js";
import { reconcileCompleteSweep } from "../discovery/discoveryReconcile.js";
import { createStandaloneAuthFlow } from "./standaloneAuth.js";
import { syncAuthMessage } from "../messages/cardMessages.js";
import { createConfigurationBroadcast } from "./configurationBroadcast.js";
import { watchConfigFile, type ConfigFileChange } from "./configFileWatch.js";
import type { SettingsChannelDeps } from "./channelDeps.js";
import { hostStatusSink } from "../messages/deliveryMessages.js";
import { createAgentInfoStore } from "../discovery/agentInfoStore.js";
import { warmShellEnv } from "../connection/spawn.js";
import { errorMessage } from "../util/errorMessage.js";
import { isAuthIntent } from "../util/errors.js";
import { agentProtocolFingerprint } from "../protocol/negotiate.js";
import { WEBAPP_CSP_IMG_SRC } from "../webview/csp.js";
import { STANDALONE_STYLESHEET } from "../webview/standaloneStyles.js";
import { THEMES } from "../presentation/themes.js";
import { createProjectRoutes, type RouteHandler } from "./projectRoutes.js";
import { isPlainObject } from "../util/guards.js";
import { createLevelledLog } from "../util/log.js";
import { readBoundedBody } from "./requestBody.js";
import { readSessionCookie, sessionClearCookie, sessionSetCookie } from "./sessionCookie.js";
import { networkOrigins } from "./networkOrigins.js";
import { httpOrigin, isWildcardHost } from "../util/bindAddress.js";
import { isLoopbackHost } from "../util/loopback.js";
import { sessionProbeBody, type SessionLoginMethod } from "../wire/sessionProbe.js";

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

/** The two bundled Latin variable faces. They load before the
 * session exchange, so their routes are public and cached for a year. */
const FONT_FILES: Readonly<Record<string, string>> = {
  "/fonts/inter.woff2": "fonts/inter.woff2",
  "/fonts/mono.woff2": "fonts/mono.woff2",
};

export function createStandaloneServer(options: Pick<ServerOptions, "host" | "config" | "clientVersion" | "stateDir" | "support" | "webappMainPath" | "cloneTicketTtlMs" | "maxPromptFrameBytes" | "uploadYield" | "authHandoff" | "credential" | "now" | "resetHooks"> = { config: { kind: "default" } }) {
  const credential = options.credential ?? options.authHandoff?.credential;
  const auth = createRuntimeAuthorization(options.authHandoff, credential);
  const loginThrottle = createLoginThrottle(options.now ?? Date.now);
  const loginMethods = (): SessionLoginMethod[] => credential === undefined ? [] : ["password"];
  const bindHost = options.host ?? "127.0.0.1";
  const networkExposed = !isLoopbackHost(bindHost);
  const configPath = options.config.kind === "path" ? options.config.path : defaultConfigPath();
  // The global behavioral settings live beside agents.json in the
  // config directory — a different root from the state dir below.
  const settingsPath = settingsPathFor(configPath);
  // One process-wide levelled log over stderr; starts at info before settings load.
  const log = createLevelledLog({ write: line => console.error(line), level: "info", now: () => new Date() });
  // The state root is resolved once and shared by every store.
  const stateDir = options.stateDir ?? resolveStateDir(process.env);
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
      const entry = agentDefinitions.forSpawn(projectId).find((candidate) => candidate.name === agentName);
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
      const sink = hostStatusSink(messageCenters.forProject(projectId));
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
  // and handler together. The regex rules (configuration, catalog) stay
  // explicit in handleRequest, in their original order.
  const routes: Record<string, { access: Access; handler: RouteHandler }> = {};
  for (const [path, file] of Object.entries(FONT_FILES)) {
    routes[`GET ${path}`] = {
      access: "public",
      handler: async ({ res, send }) => {
        try {
          const bytes = await readFile(join(webappDir, file));
          res.writeHead(200, { "Content-Type": "font/woff2", "Cache-Control": "public, max-age=31536000, immutable" });
          res.end(bytes);
        } catch { send(404, '{"error":"not found"}'); }
        return;
      },
    };
  }
  routes["GET /"] = { access: "public", handler: ({ res, send }) => {
      const nonce = randomBytes(16).toString("base64");
      res.setHeader("Content-Security-Policy", `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'self'; font-src 'self'; connect-src 'self'; img-src ${WEBAPP_CSP_IMG_SRC}; base-uri 'none'; frame-ancestors 'none'`);
      // UI refresh 7.1 / round 2: the stored theme must reach the root element
      // before the stylesheet paints, so no reload flashes Mocha. The bootstrap
      // is inlined and carries the same per-request nonce; the CSP never allows
      // 'unsafe-inline'. Mocha is the attribute-less default, and System
      // resolves through matchMedia against the stored dark/light mapping.
      const themeIds = JSON.stringify(THEMES.map(theme => theme.id));
      const themeBootstrap = `try{var t=localStorage.getItem("schaltpult.theme"),d=localStorage.getItem("schaltpult.theme.dark"),l=localStorage.getItem("schaltpult.theme.light"),ids=${themeIds};var pick=function(v,f){return ids.indexOf(v)<0?f:v};var dark=!!(window.matchMedia&&window.matchMedia("(prefers-color-scheme: dark)").matches);var id=t==="system"?(dark?pick(d,"mocha"):pick(l,"latte")):pick(t,"mocha");if(id!=="mocha")document.documentElement.dataset.theme=id}catch{}`;
      send(200, `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Schaltpult</title><link rel="icon" type="image/svg+xml" href="/favicon.svg"><script nonce="${nonce}">${themeBootstrap}</script><link rel="stylesheet" href="/styles.css"></head><body><main id="app"></main><script nonce="${nonce}" src="/main.js"></script></body></html>`, "text/html; charset=utf-8"); return;
  } };
  routes["GET /main.js"] = { access: "public", handler: async ({ send }) => {
      try { send(200, await readFile(options.webappMainPath ?? join(__dirname, "../webapp/main.js"), "utf8"), "text/javascript; charset=utf-8"); } catch { send(404, '{"error":"not found"}'); }
      return;
  } };
  routes["GET /styles.css"] = { access: "public", handler: ({ send }) => {
      send(200, STANDALONE_STYLESHEET, "text/css; charset=utf-8");
      return;
  } };
  routes["GET /favicon.svg"] = { access: "public", handler: async ({ res, send }) => {
      try {
        const bytes = await readFile(join(webappDir, "favicon.svg"));
        res.writeHead(200, { "Content-Type": "image/svg+xml", "Cache-Control": "no-store" });
        res.end(bytes);
      } catch { send(404, '{"error":"not found"}'); }
      return;
  } };
  routes["GET /api/session"] = { access: "bootstrap", handler: ({ req, send }) => {
      const cookie = readSessionCookie(req.headers.cookie);
      const authorized = cookie.kind === "one" && auth.valid(cookie.secret);
      send(authorized ? 200 : 401, JSON.stringify(sessionProbeBody(authorized, loginMethods())));
  } };
  routes["POST /api/session"] = { access: "bootstrap", handler: async ({ req, res, send }) => {
      const buffer = await readBoundedBody(req, 4096);
      if (buffer === undefined) { send(400, '{"error":"invalid request"}'); return; }
      const body = buffer.toString("utf8");
      if (!/^\s*\{\s*"token"\s*:\s*"[A-Za-z0-9_-]*"\s*\}\s*$/.test(body)) { send(400, '{"error":"invalid request"}'); return; }
      let data: unknown;
      try { data = JSON.parse(body); } catch { send(400, '{"error":"invalid request"}'); return; }
      if (!isPlainObject(data) || Object.keys(data).length !== 1 || typeof data.token !== "string") { send(400, '{"error":"invalid request"}'); return; }
      const session = auth.redeem(data.token);
      if (!session) { send(401, '{"error":"unauthorized"}'); return; }
      res.setHeader("Set-Cookie", sessionSetCookie(session));
      send(200, '{"ok":true}');
  } };
  // Only the process that published its record answers; see localServerRecord.ts.
  let localRecord: LocalServerRecord | undefined;
  routes[`POST ${LOCAL_SIGN_IN_PATH}`] = { access: "bootstrap", handler: async ({ req, res, send }) => {
      const buffer = await readBoundedBody(req, 1024);
      let body: unknown;
      try { body = JSON.parse(buffer?.toString("utf8") ?? ""); } catch { send(400, '{"error":"invalid request"}'); return; }
      const proof = localRecord === undefined ? undefined : answerLocalSignIn(localRecord, body);
      if (proof === undefined) { send(401, '{"error":"unauthorized"}'); return; }
      res.setHeader("Set-Cookie", sessionSetCookie(auth.localSession()));
      send(200, JSON.stringify({ ok: true, proof }));
  } };
  routes[`POST ${SESSION_LINK_PATH}`] = { access: "session", handler: ({ req, send }) => {
      const origins = networkOrigins(bindHost, req.socket.localPort!, credential?.allowedHosts);
      const body: SessionLinkBody = { token: auth.mintLinkToken(), expiresInMs: LINK_TOKEN_MS, origins };
      send(200, JSON.stringify(body));
  } };
  routes["POST /api/logout"] = { access: "session", handler: ({ res, send }) => {
      auth.revoke(); channel.revoke(); res.setHeader("Set-Cookie", sessionClearCookie());
      send(200, '{"ok":true}');
  } };
  for (const [route, handler] of Object.entries(createProjectRoutes({ catalog, projects, historyDocuments }))) {
    routes[route] = { access: "session", handler };
  }
  if (credential !== undefined) {
    const activeCredential = credential;
    routes["POST /api/session/password"] = { access: "bootstrap", handler: async ({ req, res, send }) => {
      const body = await readBoundedBody(req, 4096);
      if (body === undefined) { send(400, '{"error":"invalid request"}'); return; }
      const parsed = parsePasswordLoginBody(req.headers["content-type"], body);
      if (!parsed.ok) { send(400, '{"error":"invalid request"}'); return; }
      // Per-client throttle keyed by the TCP peer address; X-Forwarded-For is
      // never trusted.
      const client = throttleClientOf(req.socket.remoteAddress);
      const attempt = loginThrottle.begin(client);
      if (attempt.kind === "limited") {
        send(429, JSON.stringify({ error: "rate-limited", retryAfterMs: attempt.retryAfterMs }));
        return;
      }
      let ok = false;
      try {
        ok = await verifyCredential(activeCredential, parsed.username, parsed.password);
      } finally {
        loginThrottle.finish(ok, client);
      }
      if (!ok) { send(401, '{"error":"unauthorized"}'); return; }
      const secret = auth.mintSession();
      res.setHeader("Set-Cookie", sessionSetCookie(secret));
      send(200, '{"ok":true}');
    } };
  }
  const handleRequest = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    // Names this process so a tab can tell a restarted server from the dying one.
    res.setHeader(RUNTIME_TAG_HEADER, runtimeTagOf(runtimeId));
    const url = req.url ?? "/";
    // Routing matches the pathname only; a query string is never a route.
    const pathname = url.split("?")[0];
    const route = `${req.method} ${pathname}`;
    const catalogMatch = pathname.match(/^\/api\/projects\/([A-Za-z0-9_-]+)\/catalog$/);
    const branchMatch = pathname.match(/^\/api\/projects\/([A-Za-z0-9_-]+)\/branch$/);
    // The authorized management projection; env is included
    // here and nowhere else. Session-only, like every project route.
    const configurationMatch = pathname.match(/^\/api\/projects\/([A-Za-z0-9_-]+)\/configuration$/);
    const entry = routes[route];
    const access = entry?.access;
    const send = (status: number, body: string, type = "application/json") => { res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store" }); res.end(body); };
    if (entry === undefined && !catalogMatch && !branchMatch && !configurationMatch) { send(404, '{"error":"not found"}'); return; }
    const address = server.address();
    if (!address || typeof address === "string") { send(403, '{"error":"forbidden"}'); return; }
    const verdict = authorize(req, address.port, access ?? "session", auth, networkExposed, credential?.allowedHosts);
    if (verdict !== 200) { send(verdict, verdict === 401 ? '{"error":"unauthorized"}' : '{"error":"forbidden"}'); return; }
    if (entry !== undefined) { await entry.handler({ req, res, send }); return; }
    // The three project reads below.
    if (req.method !== "GET") { res.setHeader("Allow", "GET"); send(405, '{"error":"method not allowed"}'); return; }
    if (configurationMatch) {
      // Validate the id against the catalog, never create a
      // runtime. A read is a read: nothing here activates or spawns.
      const snapshot = await catalog.load();
      const record = snapshot.state === "ready" ? snapshot.projects.find(project => project.id === configurationMatch[1]) : undefined;
      if (record === undefined) { send(404, '{"error":"unknown project"}'); return; }
      const effective = await agentDefinitions.snapshot(record.id);
      const store = await agentDefinitions.diagnostics();
      send(200, JSON.stringify({
        projectId: record.id,
        canonicalDir: record.canonicalDir,
        // Management projection: env, defining scope and per-layer revisions.
        entries: toManagementSnapshot(effective),
        ...advertisedOptionsField(
          (agentName) => historyDocuments.forProject(record.id).options.get(agentName),
          effective.map(entry => entry.name),
        ),
        source: store.source,
        store: { state: store.state },
        diagnostics: store.diagnostics,
      }));
      return;
    }
    if (branchMatch) {
      const snapshot = await catalog.load();
      const record = snapshot.state === "ready" ? snapshot.projects.find(project => project.id === branchMatch[1]) : undefined;
      if (record === undefined) { send(404, '{"error":"unknown project"}'); return; }
      const head = await readGitHead(record.canonicalDir);
      send(200, JSON.stringify(head === undefined ? { branch: null } : { branch: head.name, detached: head.detached }));
      return;
    }
    if (catalogMatch) {
      // A saved-but-unopened project still resolves; no runtime needed.
      const snapshot = await catalog.load();
      const record = snapshot.state === "ready" ? snapshot.projects.find(project => project.id === catalogMatch[1]) : undefined;
      if (record === undefined) { send(404, '{"error":"unknown project"}'); return; }
      const effective = await agentDefinitions.snapshot(record.id);
      const store = await agentDefinitions.diagnostics();
      send(200, JSON.stringify({
        projectId: record.id,
        canonicalDir: record.canonicalDir,
        // Display-only projection: env values are the documented credential
        // slot and never belong in the browser (least privilege).
        entries: effective.map(toCatalogEntry),
        source: store.source,
        store: { state: store.state },
        diagnostics: store.diagnostics,
      }));
      return;
    }
    send(200, '{"ok":true}');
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
      log.error(`server: request failed (${error instanceof Error ? error.message : String(error)})`);
      try {
        if (!res.headersSent) {
          res.writeHead(400, { "Content-Type": "application/json", "Cache-Control": "no-store" });
          res.end('{"error":"invalid request"}');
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
    log.info(`server: listening (schaltpult ${clientVersion}, host=${bindHost}, port=${typeof address === "object" && address !== null ? address.port : "?"}, node=${process.version}, platform=${process.platform}-${process.arch}, log level=${log.level()})`);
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
  const settingsDeps: SettingsChannelDeps = {
    resolve: projectId => resolveSettings(projectId),
    save: request => {
      if (request.scope === "global") {
        return settings.save({ key: request.key, value: request.value, expectedRevision: request.expectedRevision }).then((result) => {
          settingsWiring.completeGlobalMutation();
          return result;
        });
      }
      return configuration.saveSetting({
        projectId: request.projectId,
        key: request.key,
        value: request.value,
        expectedRevision: request.expectedRevision,
      });
    },
    remove: request => {
      if (request.scope === "global") {
        return settings.remove({ key: request.key, expectedRevision: request.expectedRevision }).then((result) => {
          settingsWiring.completeGlobalMutation();
          return result;
        });
      }
      return configuration.removeSetting({
        projectId: request.projectId,
        key: request.key,
        expectedRevision: request.expectedRevision,
      });
    },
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
    ...(credential?.allowedHosts === undefined ? {} : { allowedHosts: credential.allowedHosts }),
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
    admitLocal: (record: LocalServerRecord) => { localRecord = record; },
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
  const server = createStandaloneServer(options);
  // Before any store reads: what it reads must stay true until it writes.
  const unlock = await lockStateDir(options.stateDir ?? resolveStateDir(process.env), server.log);
  try {
    return await startLocked(options, server, unlock);
  } catch (error) {
    unlock();
    throw error;
  }
}

async function startLocked(options: ServerOptions, server: ReturnType<typeof createStandaloneServer>, unlock: () => void) {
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
  server.watchConfigFiles();
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("listener unavailable");
  const urlHost = options.host === undefined || isWildcardHost(options.host) ? "127.0.0.1" : options.host;
  const origin = httpOrigin(urlHost, address.port);
  let withdraw = async (): Promise<void> => {};
  if (options.announceLocal === true) {
    const record = { origin, key: newLocalKey(), pid: process.pid };
    server.admitLocal(record);
    const announcement = await announceLocalServer(options.stateDir ?? resolveStateDir(process.env), record);
    withdraw = announcement.withdraw;
    if (announcement.warning !== undefined) server.log.warn(`server: ${announcement.warning}`);
  }
  return {
    server,
    url: `${origin}/#${server.bootstrapToken}`,
    dispose: async () => {
      try {
        await withdraw();
        await new Promise<void>((resolve, reject) => { server.disposeChannels(); server.closeAllConnections(); server.close(err => err ? reject(err) : resolve()); });
      } finally {
        unlock();
      }
    },
  };
}
