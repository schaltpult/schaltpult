// The short-lived discovery connection that
// serves live `session/list` pages for the Agents tree. Consent + workspace
// trust gate BEFORE any spawn; single-flight per "agent\0cwd";
// tracked termination with close on all four exits (pagination exhausted,
// branch close, error, dispose); the connection is NEVER reused as a chat.
// vscode-free — all host seams are injected.

import type { AcpPeer } from "../protocol/peer.js";
import { negotiateProtocol, type NegotiateAttempt, type ProtocolVersionCache } from "../protocol/negotiate.js";
import type { NegotiatedProtocol } from "../domain/agentProtocol.js";
import type { ChildProcess } from "node:child_process";
import type { SpawnedAgent, AgentDefinition, CrashInfo } from "../connection/spawnTypes.js";
import { STDERR_CLOSE_GRACE_MS } from "../connection/spawn.js";
import type { ConsentLaunchTuple } from "../storage/consentIdentity.js";
import type { InitializeResult } from "../connection/initializeTypes.js";
import type { AuthMethodView } from "../connection/initializeTypes.js";
import { retireOwned, type RetirementReason } from "../host/ownedRetirement.js";
import type { DiscoveryTarget } from "./discoveryIdentity.js";
import { ANSWER_TIMEOUT_MS, NOT_ANSWERED, NOT_STARTED, START_TIMEOUT_MS, type AgentTimeouts } from "./agentTimeouts.js";
import { fieldsOf, isObjectLike } from "../util/guards.js";
import { prefixLog, type Log } from "../util/log.js";
import { secretRedactor } from "../util/secretRedactor.js";
import { errorMessage } from "../util/errorMessage.js";

/** Metadata-only view of an agent-supplied SessionInfo. */
export type RemoteSessionInfo = {
  sessionId: string;
  cwd: string;
  title: string | undefined;
  /** Parsed from the ISO `updatedAt` — undefined when missing or unparseable. */
  lastActiveAt: number | undefined;
};

export type DiscoveryEvent =
  /** A new authorized operation was ACCEPTED (post gates) — the only event
   * that may mark a listing busy. Retains cached rows; resets the first-page
   * cursor and loadingMore. Duplicate intents emit nothing. */
  | { type: "start" }
  | { type: "page"; rows: RemoteSessionInfo[]; nextCursor: string | null; /** true when this page STARTS a fresh sweep (page 1) — cached rows are replaced, not appended. */
    restart: boolean }
  /** Pagination exhausted cleanly (no error on any fetched page). */
  | { type: "complete"; rows: RemoteSessionInfo[] }
  | { type: "error"; error: unknown; authRequired: boolean }
  /** closeBranch cancelled an in-flight refresh — the tree keeps its rows. */
  | { type: "cancelled" }
  | { type: "loadMoreFetching" };

export type DiscoveryOutcome =
  | { status: "consent-required" }
  | { status: "untrusted" }
  | { status: "ok"; rows: RemoteSessionInfo[]; nextCursor: string | null }
  | { status: "error"; error: unknown; authRequired: boolean }
  | { status: "cancelled" };

/** Host-side tier-2 live-listing state per (agentName, cwd) — reduced from
 * DiscoveryEvents, rendered by the session tree model. Host-lifetime only
 * (NOT persisted — the history store is the only cross-restart memory). */
export type LiveListingState = {
  status: "loading" | "rows" | "empty" | "error" | "auth";
  /** Agent page order, pages appended — never re-sorted. */
  rows: RemoteSessionInfo[];
  /** Opaque next cursor; null = exhausted or unknown. */
  nextCursor: string | null;
  error: string | undefined;
  loadingMore: boolean;
};

export function reduceListingEvent(prev: LiveListingState | undefined, event: DiscoveryEvent): LiveListingState {
  const base: LiveListingState = prev ?? {
    status: "loading", rows: [], nextCursor: null, error: undefined, loadingMore: false,
  };
  switch (event.type) {
    case "start":
      // Cached rows are retained underneath; only the sweep bookkeeping resets.
      return { ...base, status: "loading", nextCursor: null, loadingMore: false, error: undefined };
    case "page": {
      const rows = event.restart ? event.rows : [...base.rows, ...event.rows];
      return {
        ...base,
        status: rows.length > 0 ? "rows" : "empty",
        rows,
        nextCursor: event.nextCursor,
        loadingMore: false,
      };
    }
    case "complete":
      return { ...base, status: base.rows.length > 0 ? "rows" : "empty", nextCursor: null, loadingMore: false };
    case "error":
      return {
        ...base,
        status: event.authRequired ? "auth" : "error",
        error: String(fieldsOf(event.error).message ?? event.error),
        loadingMore: false,
      };
    case "cancelled":
      return { ...base, loadingMore: false };
    case "loadMoreFetching":
      return { ...base, loadingMore: true };
  }
}

export type DiscoveryDeps = AgentTimeouts & {
  /** Refused BEFORE spawn when the workspace is untrusted. */
  isTrusted(): boolean;
  /** Fingerprint gate — refused BEFORE spawn when not consented. */
  hasConsent(agentName: string, launchTuple: ConsentLaunchTuple): boolean;
  spawnAgent(agentDefinition: AgentDefinition, cwd: string): SpawnedAgent;
  /** The connector receives the agent name so its traffic tap can label
   * frames without a synthetic chat identity. */
  connect(
    child: ChildProcess,
    agentName: string,
    /** V8: the negotiated version of this attempt (greeting/diagnostics). */
    negotiated?: NegotiatedProtocol,
  ): { peer: AcpPeer; close(): void };
  /** The SAME seam as chat spawns: initializeConnection + capabilityCache
   * write + tree refresh. */
  initialize(
    agentName: string,
    peer: AcpPeer,
    negotiated?: NegotiatedProtocol,
  ): Promise<InitializeResult>;
  isAuthIntent(error: unknown): boolean;
  /** V8: persisted negotiated-version cache; absent = no caching. */
  versionCache?: ProtocolVersionCache;
  log: Log;
  /** Every event carries the full target it was created under. */
  onEvent(target: DiscoveryTarget, event: DiscoveryEvent): void;
};

type Branch = {
  agentName: string;
  cwd: string;
  target: DiscoveryTarget;
  agentDefinition: AgentDefinition;
  process: SpawnedAgent | undefined;
  connection: { peer: AcpPeer; close(): void } | undefined;
  abort: AbortController | undefined;
  /** Next cursor to fetch; null = exhausted or never started. Opaque. */
  cursor: string | null;
  fetching: boolean;
  closed: boolean;
  authMethods: AuthMethodView[];
  /** Settles the in-flight fetchPage gate — used by teardown on close paths. */
  cancelPending?: () => void;
  /** Per-definition launch-secret redactor (cached by definition identity). */
  redact: (text: string) => string;
  /** One terminal log line per operation, shared by every error path. */
  terminalGuard: { logged: boolean };
};

const keyOf = (agentName: string, cwd: string): string => `${agentName}\0${cwd}`;
/** Tail cap for the crash stderr carried in a discovery error (chat crash row parity). */
const CRASH_STDERR_MAX_CHARS = 2000;

/** Per-field defensive parse of one SessionInfo (parseAuthMethods pattern).
 * An entry without a non-empty string sessionId/cwd is dropped, never guessed. */
function parseSessionInfo(raw: unknown): RemoteSessionInfo | undefined {
  if (!isObjectLike(raw)) return undefined;
  const e = raw;
  if (typeof e.sessionId !== "string" || e.sessionId.length === 0) return undefined;
  if (typeof e.cwd !== "string" || e.cwd.length === 0) return undefined;
  const title = typeof e.title === "string" && e.title.length > 0 ? e.title : undefined;
  let lastActiveAt: number | undefined;
  if (typeof e.updatedAt === "string") {
    const ms = Date.parse(e.updatedAt);
    if (!Number.isNaN(ms)) lastActiveAt = ms;
  }
  return { sessionId: e.sessionId, cwd: e.cwd, title, lastActiveAt };
}

function parsePage(raw: unknown): { rows: RemoteSessionInfo[]; nextCursor: string | null } {
  const shape = fieldsOf(raw);
  const sessions = Array.isArray(shape.sessions) ? shape.sessions : [];
  const rows: RemoteSessionInfo[] = [];
  for (const s of sessions) {
    const row = parseSessionInfo(s);
    if (row !== undefined) rows.push(row);
  }
  // Missing OR null nextCursor = end; the token itself stays opaque.
  const nextCursor = typeof shape.nextCursor === "string" && shape.nextCursor.length > 0
    ? shape.nextCursor
    : null;
  return { rows, nextCursor };
}

export function createDiscoveryListing(deps: DiscoveryDeps): {
  /** The caller-supplied target is the identity of the whole sweep. */
  expand(target: DiscoveryTarget, agentDefinition: AgentDefinition): Promise<DiscoveryOutcome>;
  loadMore(agentName: string, cwd: string): Promise<DiscoveryOutcome>;
  closeBranch(agentName: string, cwd: string): void;
  /** Same-connection retry after agent-type auth —
   * re-runs page one on the parked branch's connection. Guarded: a closed,
   * missing or fetching branch is a no-op; a connection-local authenticated
   * owner is NEVER closed here. */
  retryAfterAuth(agentName: string, cwd: string): Promise<DiscoveryOutcome>;
  /** Tree-scoped auth: agent-type authenticate(methodId) on the
   * branch's own connection — never another chat's chatId. */
  authenticate(agentName: string, cwd: string, methodId: string): Promise<void>;
  /** The discovery initialize's advertised methods (for the tree auth card). */
  authMethods(agentName: string, cwd: string): AuthMethodView[];
  dispose(): Promise<void>;
} {
  const branches = new Map<string, Branch>();
  const inFlight = new Map<string, Promise<DiscoveryOutcome>>();
  // Every acquired process stays tracked through termination —
  // teardown records its kill promise here until it settles, so dispose()
  // awaits completion even after the branch left the active map.
  const pendingTerminations = new Set<Promise<void>>();
  const trackTermination = (termination: Promise<void>): void => {
    pendingTerminations.add(termination);
    void termination.then(
      () => pendingTerminations.delete(termination),
      () => pendingTerminations.delete(termination),
    );
  };
  const redactors = new WeakMap<AgentDefinition, (text: string) => string>();

  function redactorFor(agentDefinition: AgentDefinition): (text: string) => string {
    let redact = redactors.get(agentDefinition);
    if (redact === undefined) {
      redact = secretRedactor(agentDefinition);
      redactors.set(agentDefinition, redact);
    }
    return redact;
  }

  /** Every listing event leaves here, so the debug trace cannot miss one. */
  function emitEvent(target: DiscoveryTarget, event: DiscoveryEvent): void {
    const detail = event.type === "page"
      ? ` (sessions=${event.rows.length}, more=${event.nextCursor !== null}, restart=${event.restart})`
      : event.type === "error" ? ` (authRequired=${event.authRequired})` : "";
    deps.log.debug(`discoveryListing[${target.agentName}]: ${event.type}${detail} in ${target.cwd}`);
    deps.onEvent(target, event);
  }

  function logTerminal(
    agentName: string,
    redact: (text: string) => string,
    error: unknown,
    authRequired: boolean,
    guard: { logged: boolean },
  ): void {
    if (guard.logged) return;
    guard.logged = true;
    const detail = redact(errorMessage(error));
    if (authRequired) {
      deps.log.info(`discoveryListing[${agentName}]: authentication required: ${detail}`);
    } else {
      deps.log.error(`discoveryListing[${agentName}]: listing failed: ${detail}`);
    }
  }

  function teardown(branch: Branch, opts: { cancelPending?: boolean; reason?: RetirementReason } = {}): void {
    // Branch termination runs through the shared owned-resource
    // retirement policy — the OS kill stays in the process-tree modules.
    const reason = opts.reason ?? "discovery";
    const process = branch.process;
    branch.process = undefined;
    retireOwned(reason, {
      publish: () => {
        // Map ownership is caller-side (retire()); a branch has no
      // reentrant completion guard of its own.
      },
      revoke() {
        branch.closed = true;
        branch.cursor = null;
        if (opts.cancelPending !== false) {
          branch.fetching = false;
          const pending = branch.cancelPending;
          branch.cancelPending = undefined;
          if (pending !== undefined) {
            emitEvent(branch.target, { type: "cancelled" });
            pending();
          }
        }
      },
      abort() {
        branch.abort?.abort();
        branch.abort = undefined;
      },
      async optionalClose() {
        // Discovery connections are never session-bearing — there is
        // no optional close RPC to await.
      },
      closeTransport() {
        try {
          branch.connection?.close();
        } catch {
          /* already closed */
        }
        branch.connection = undefined;
      },
      // Shape: a failed kill must never reject the teardown path.
      kill: () => (process !== undefined ? process.kill() : Promise.resolve()),
      ...(process !== undefined ? { exited: process.exited } : {}),
      track: trackTermination,
      log: prefixLog(deps.log, "discoveryListing"),
    });
  }

  /** Captured-owner removal — an asynchronous cleanup site may
   * only delete the map entry it still owns. A retired branch's late settle
   * must never remove the replacement that displaced it. */
  function retire(key: string, branch: Branch): void {
    if (branches.get(key) === branch) branches.delete(key);
  }

  /** One session/list request against the branch's open connection. The
   * gate resolves either from the request chain or from teardown's
   * cancelPending — never a race between the two. */
  function fetchPage(branch: Branch, cursor: string | null): Promise<DiscoveryOutcome> {
    const controller = new AbortController();
    branch.abort = controller;
    branch.fetching = true;
    let settled = false;
    let resolveGate!: (outcome: DiscoveryOutcome) => void;
    const gate = new Promise<DiscoveryOutcome>((resolve) => {
      resolveGate = resolve;
    });
    let answerTimer: NodeJS.Timeout | undefined;
    const finish = (outcome: DiscoveryOutcome): DiscoveryOutcome => {
      if (settled) return outcome;
      settled = true;
      clearTimeout(answerTimer);
      if (branch.abort === controller) branch.abort = undefined;
      branch.cancelPending = undefined;
      branch.fetching = false;
      resolveGate(outcome);
      return outcome;
    };
    const cancelPending = (): void => {
      finish({ status: "cancelled" });
    };
    branch.cancelPending = cancelPending;
    void (async (): Promise<DiscoveryOutcome> => {
      const response = await Promise.race([
        branch.connection!.peer.listSessions(
          { cwd: branch.cwd, ...(cursor !== null ? { cursor } : {}) },
          controller.signal,
        ),
        new Promise<never>((_resolve, reject) => {
          answerTimer = setTimeout(() => reject(new Error(NOT_ANSWERED)), deps.answerTimeoutMs ?? ANSWER_TIMEOUT_MS);
        }),
      ]);
      // A retired branch's late answer is inert — no page or
      // complete event, no cursor write, no teardown of a replacement branch.
      if (branch.closed || controller.signal.aborted) {
        return finish({ status: "cancelled" });
      }
      const page = parsePage(response);
      branch.cursor = page.nextCursor;
      emitEvent(branch.target, {
        type: "page",
        ...page,
        restart: cursor === null,
      });
      if (page.nextCursor === null) {
        emitEvent(branch.target, { type: "complete", rows: page.rows });
        // Pagination complete — the connection is short-lived. No pending
        // fetch remains, so teardown must not cancel this gate.
        teardown(branch, { cancelPending: false });
      }
      return finish({ status: "ok", rows: page.rows, nextCursor: page.nextCursor });
    })().catch((error: unknown): DiscoveryOutcome => {
      if (branch.closed || controller.signal.aborted) return finish({ status: "cancelled" });
      const authRequired = deps.isAuthIntent(error);
      logTerminal(branch.agentName, branch.redact, error, authRequired, branch.terminalGuard);
      emitEvent(branch.target, { type: "error", error, authRequired });
      // Non-auth errors tear the connection down; auth parks it open for the
      // tree-scoped authenticate flow. Either way THIS chain owns the
      // outcome — teardown must not cancel the gate it is about to resolve.
      if (!authRequired) teardown(branch, { cancelPending: false });
      return finish({ status: "error", error, authRequired });
    }).catch(() => {
      // finish already ran via cancelPending (teardown) — swallow the late
      // agent answer's follow-up rejection.
      return { status: "cancelled" } as const;
    });
    return gate;
  }

  async function runExpand(
    target: DiscoveryTarget,
    agentDefinition: AgentDefinition,
  ): Promise<DiscoveryOutcome> {
    const { agentName, cwd } = target;
    // Gates BEFORE spawn — consent first, then trust.
    if (!deps.hasConsent(agentName, agentDefinition)) {
      deps.log.debug(`discoveryListing[${agentName}]: not listed (consent-required)`);
      return { status: "consent-required" };
    }
    if (!deps.isTrusted()) {
      deps.log.debug(`discoveryListing[${agentName}]: not listed (untrusted)`);
      return { status: "untrusted" };
    }
    // Accepted-work marker — emitted once per authorized operation,
    // AFTER the gates refused and BEFORE any spawn or RPC. A refused work
    // request never marks the listing busy.
    emitEvent(target, { type: "start" });
    const key = keyOf(agentName, cwd);
    const branch: Branch = {
      agentName, cwd, target, agentDefinition,
      process: undefined, connection: undefined, abort: undefined,
      cursor: null, fetching: false, closed: false, authMethods: [],
      redact: redactorFor(agentDefinition),
      terminalGuard: { logged: false },
    };
    // A displaced branch (e.g. auth-parked, connection+process still alive)
    // must be torn down — otherwise its agent process leaks.
    const prev = branches.get(key);
    if (prev !== undefined) teardown(prev);
    branches.set(key, branch);
    /** A process death during any attempt owns the listing error. */
    let died = false;
    /** Ends the attempt under way as a process death does. */
    let failAttempt: ((error: unknown) => void) | undefined;
    let late = false;
    const startTimer = setTimeout(() => {
      late = true;
      failAttempt?.(new Error(NOT_STARTED));
    }, deps.startTimeoutMs ?? START_TIMEOUT_MS);
    /** Closed-branch epilogue: teardown, retire, then death-or-cancelled. */
    const settleClosedBranch = (deathError: () => Error): DiscoveryOutcome => {
      teardown(branch, { cancelPending: false });
      retire(key, branch);
      // Death owns the error; any other retirement (closeBranch, refresh
      // replacement, dispose) keeps its cancelled semantics.
      if (!died) return { status: "cancelled" };
      const error = deathError();
      logTerminal(branch.agentName, branch.redact, error, false, branch.terminalGuard);
      return { status: "error", error, authRequired: false };
    };
    try {
      /** V8: retire one attempt (the discarded v2 probe) without closing the
       * branch. Same owned-retirement policy as teardown; no session exists. */
      const retireAttempt = (process: SpawnedAgent, connection: { close(): void }): Promise<void> =>
        retireOwned("discovery", {
          publish: () => {},
          revoke: () => {},
          abort: () => {},
          optionalClose: async () => {},
          closeTransport() {
            try { connection.close(); } catch { /* already closed */ }
          },
          kill: () => process.kill(),
          track: trackTermination,
          log: prefixLog(deps.log, "discoveryListing"),
        });
      const attemptFor = (_version: 1 | 2, negotiated: NegotiatedProtocol): NegotiateAttempt => {
        // The branch can be closed while the v2 probe is being retired; a
        // fallback spawn after teardown would have no owner to kill it.
        if (branch.closed) throw new Error("listing retired before the agent was spawned");
        if (late) throw new Error(NOT_STARTED);
        const process = deps.spawnAgent(agentDefinition, cwd);
        branch.process = process;
        // A discovery child is not a black box —
        // stderr is mirrored to the host log (chat parity, chatAggregate.ts
        // onStderrLine), and process death is a listing error, not an eternal
        // "Loading…" leaf. exited REJECTS on launch failure (posix.ts child
        // "error"); onCrash covers a post-spawn death the transport may not
        // surface before initialize pends forever.
        process.onStderrLine((line) => deps.log.debug(`discoveryListing[${agentName}]: ${branch.redact(line)}`));
        let discarded = false;
        let deadError: Error | undefined;
        let dead!: () => void;
        // Resolves (never rejects) so a death after initialize settled leaves
        // no unhandled rejection; initialize() turns it into a throw.
        const processDead = new Promise<"dead">((resolve) => {
          dead = () => resolve("dead");
        });
        const failListing = (error: unknown): void => {
          if (discarded || branch.closed) return; // retired/discarded attempt is inert
          died = true;
          deadError = error instanceof Error ? error : new Error(String(error));
          // Process death is a new terminal outcome even after an auth-parked
          // listing already logged its auth line.
          branch.terminalGuard = { logged: false };
          logTerminal(branch.agentName, branch.redact, error, false, branch.terminalGuard);
          emitEvent(target, { type: "error", error, authRequired: false });
          teardown(branch, { cancelPending: false });
          retire(key, branch);
          dead();
        };
        failAttempt = failListing;
        const deathError = (info: CrashInfo): Error => {
          const redacted = branch.redact(info.stderr).trim();
          const stderr = redacted.length > CRASH_STDERR_MAX_CHARS
            ? redacted.slice(redacted.length - CRASH_STDERR_MAX_CHARS)
            : redacted;
          return new Error(`agent exited unexpectedly${stderr.length > 0 ? `: ${stderr}` : ""} (code ${info.code ?? "?"} signal ${info.signal ?? "none"})`);
        };
        const hasExitComplete = typeof process.onExitComplete === "function";
        let terminalInfo: CrashInfo | undefined;
        let resolveTerminal!: (info: CrashInfo) => void;
        const terminal = new Promise<CrashInfo>((resolve) => { resolveTerminal = resolve; });
        const noteTerminal = (info: CrashInfo): void => {
          terminalInfo = info;
          resolveTerminal(info);
          failListing(deathError(info));
        };
        // ANY exit while the branch is live is death — `exited` RESOLVES
        // on a clean exit (code 0), which onCrash deliberately suppresses, so a
        // child that dies cleanly before/while initialize pends would otherwise
        // leave the race unsettled (eternal "Loading…" leaf). Real spawns report
        // the completion (stderr tail + exit code) through onExitComplete.
        process.exited
          .then((info) => {
            if (hasExitComplete) return;
            const exit = info as Partial<CrashInfo> | undefined;
            if (exit !== undefined && exit !== null) {
              failListing(new Error(`agent exited unexpectedly (code ${exit.code ?? "?"} signal ${exit.signal ?? "none"})`));
            } else {
              failListing(new Error("agent process exited before listing completed"));
            }
          })
          .catch((error: unknown) => {
            failListing(error instanceof Error ? error : new Error(String(error)));
          });
        if (hasExitComplete) {
          process.onExitComplete!(noteTerminal);
        } else {
          process.onCrash(noteTerminal);
          process.onCleanExit?.(noteTerminal);
        }
        const connection = deps.connect(process.child, agentName, negotiated);
        branch.connection = connection;
        return {
          // The initialize seam writes the capability cache (contradiction
          // rewrite) and refreshes the tree — identical to a chat initialize.
          initialize: async () => {
            try {
              const result = await Promise.race([
                deps.initialize(agentName, connection.peer, negotiated),
                processDead,
              ]);
              if (result === "dead") {
                throw deadError ?? new Error("agent process died before initialize completed");
              }
              return result;
            } catch (error) {
              if (deadError !== undefined) throw deadError;
              if (!hasExitComplete || discarded || branch.closed) throw error;
              // A process exit closes the transport before the exit event lands;
              // wait briefly and prefer the death error it carries.
              const exitedSoon = await new Promise<boolean>((resolve) => {
                const timer = setTimeout(() => resolve(false), STDERR_CLOSE_GRACE_MS);
                process.exited.then(
                  () => { clearTimeout(timer); resolve(true); },
                  () => { clearTimeout(timer); resolve(false); },
                );
              });
              if (deadError !== undefined) throw deadError;
              if (!exitedSoon || discarded || branch.closed) throw error;
              throw deathError(terminalInfo ?? await terminal);
            }
          },
          discard: async () => {
            discarded = true;
            if (branch.process === process) branch.process = undefined;
            if (branch.connection === connection) branch.connection = undefined;
            await retireAttempt(process, connection);
          },
        };
      };
      const negotiated = await negotiateProtocol({
        protocol: agentDefinition.protocol,
        agentName,
        definition: agentDefinition,
        ...(deps.versionCache !== undefined ? { cache: deps.versionCache } : {}),
        attempt: attemptFor,
        onFallback: () => deps.log.info(`discoveryListing[${agentName}]: agent speaks ACP v1; reconnected with v1`),
        log: prefixLog(deps.log, "discoveryListing"),
      });
      clearTimeout(startTimer);
      const init = negotiated.init;
      if (branch.closed) {
        return settleClosedBranch(() => new Error("agent process died before initialize completed"));
      }
      branch.authMethods = init.authMethods;
      // Only THIS connection's initialize record authorizes the
      // session/list call site — the cache selected the source, the fresh
      // record gates the RPC. A contradiction degrades visibly, never silently.
      if (init.capabilities.sessionList !== true) {
        const error = new Error("session/list is not advertised by this connection — history falls back to the local store");
        logTerminal(branch.agentName, branch.redact, error, false, branch.terminalGuard);
        emitEvent(target, { type: "error", error, authRequired: false });
        teardown(branch, { cancelPending: false });
        retire(key, branch);
        return { status: "error", error, authRequired: false };
      }
      return await fetchPage(branch, null);
    } catch (error) {
      // A late initialize failure after retirement is inert —
      // no error event over the current listing.
      if (branch.closed) {
        return settleClosedBranch(() => error instanceof Error ? error : new Error(String(error)));
      }
      const authRequired = deps.isAuthIntent(error);
      logTerminal(branch.agentName, branch.redact, error, authRequired, branch.terminalGuard);
      emitEvent(target, { type: "error", error, authRequired });
      teardown(branch);
      retire(key, branch);
      return { status: "error", error, authRequired };
    } finally {
      clearTimeout(startTimer);
    }
  }

  return {
    expand(target, agentDefinition) {
      const { agentName, cwd } = target;
      const key = keyOf(agentName, cwd);
      // Single-flight: two expands of one (agent, cwd) = one spawn.
      const existing = inFlight.get(key);
      if (existing !== undefined) return existing;
      // Reserve the slot BEFORE runExpand executes — its synchronous
      // prefix (gate checks, start event, spawn) can re-enter expand() via
      // host invalidation; the reservation must already own the key. A
      // duplicate returns the existing flight with no events or mutations.
      let resolveFlight!: (outcome: DiscoveryOutcome) => void;
      let rejectFlight!: (error: unknown) => void;
      const flight = new Promise<DiscoveryOutcome>((resolve, reject) => {
        resolveFlight = resolve;
        rejectFlight = reject;
      });
      inFlight.set(key, flight);
      void runExpand(target, agentDefinition).then(resolveFlight, rejectFlight);
      // Identity-safe release: a late finally must never delete a replacement.
      void flight.finally(() => {
        if (inFlight.get(key) === flight) inFlight.delete(key);
      }).catch(() => { /* flight rejections reach the callers awaiting it; the release chain only cleans up */ });
      return flight;
    },

    async loadMore(agentName, cwd) {
      const branch = branches.get(keyOf(agentName, cwd));
      // No re-spawn here: a closed branch re-spawns only via a fresh expand.
      if (branch === undefined || branch.closed || branch.connection === undefined) {
        return { status: "cancelled" };
      }
      if (branch.fetching || branch.cursor === null) return { status: "cancelled" };
      branch.terminalGuard = { logged: false };
      emitEvent(branch.target, { type: "loadMoreFetching" });
      return fetchPage(branch, branch.cursor);
    },

    closeBranch(agentName, cwd) {
      const key = keyOf(agentName, cwd);
      const branch = branches.get(key);
      if (branch === undefined) return;
      teardown(branch);
      retire(key, branch);
      // Free the cancelled flight's ownership so an immediate
      // re-expand or explicit refresh is NOT joined to the retired promise.
      // The old flight's late finally releases only if it still owns the key.
      inFlight.delete(key);
    },

    async retryAfterAuth(agentName, cwd) {
      const key = keyOf(agentName, cwd);
      const branch = branches.get(key);
      if (branch === undefined || branch.closed || branch.connection === undefined) {
        return { status: "cancelled" };
      }
      if (branch.fetching) return { status: "cancelled" };
      // Same accepted-work semantics as a fresh expand: cached rows retained,
      // cursor + loadingMore reset, sweep bookkeeping restarted.
      emitEvent(branch.target, { type: "start" });
      // Revalidate ownership after the (synchronous) event pass: a reentrant
      // closeBranch/transition may have retired the branch.
      if (branches.get(key) !== branch || branch.closed || branch.connection === undefined) {
        return { status: "cancelled" };
      }
      branch.terminalGuard = { logged: false };
      return fetchPage(branch, null);
    },

    async authenticate(agentName, cwd, methodId) {
      const branch = branches.get(keyOf(agentName, cwd));
      if (branch === undefined || branch.connection === undefined) {
        throw new Error("discoveryListing: no open discovery connection to authenticate on");
      }
      await branch.connection.peer.authenticate(methodId);
    },

    authMethods(agentName, cwd) {
      return branches.get(keyOf(agentName, cwd))?.authMethods ?? [];
    },

    async dispose() {
      for (const key of [...branches.keys()]) {
        const branch = branches.get(key)!;
        teardown(branch, { reason: "shutdown" });
        retire(key, branch);
        inFlight.delete(key);
      }
      // Shutdown does not return while any acquired discovery
      // process termination is still unsettled.
      await Promise.allSettled([...pendingTerminations]);
    },
  };
}
