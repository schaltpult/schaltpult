// One per-connection Agents session. It owns
// this tab's expansion set, one discovery slot per expanded agent, one-shot
// row statuses, and the snapshot projection over host facts. Discovery
// operations live in the project runtime; this session only retains and
// releases them by the host-held operation id and fences late events with a
// per-slot token. The client never names an operation id, a cwd or a cursor.
//
// The same session owns the inline consent grant — the
// durable exact agent definition store, awaited before any start — and the per-operation
// sign-in (an advertised agent-type method, validated host-side against the
// slot's own operation, one same-connection retry). Neither path touches a
// chat, a consent surface or an auth frame.

import type { AgentsIntent, AgentsRowAnnotation, AgentsRowView, AgentsSnapshot } from "../agentsView/contract.js";
import type { AgentsValidatorState, AgentsSessionRowFacts } from "../agentsView/intentValidator.js";
import type { CatalogEntry } from "../discovery/catalog.js";
import type { SessionCapabilityRecord } from "../discovery/capabilityCache.js";
import type { HistoryEntry } from "../chat/historyStore.js";
import type { DiscoveryOperationState } from "./discoveryOperations.js";
import type { ProjectRuntime } from "./projectTypes.js";
import type { ProjectEvents } from "./projectEvents.js";
import {
  openSessionRefsOf,
  selectTier2Source,
  type OpenSessionRef,
  type SessionTreeAuthMethod,
} from "../sessionTree/model.js";
import { planOpenSession, type OpenSessionPlan } from "../sessionTree/openSession.js";
import { launchIdentityOf } from "../discovery/discoveryIdentity.js";
import { runSessionDeletion } from "../application/sessionDeletionFlow.js";
import { SESSION_DELETION_COPY } from "../presentation/sessionDeletionCopy.js";
import { AGENTS_STATUS_TEXT } from "./agentsCopy.js";
import {
  BROWSER_AGENTS_ACTIONS,
  agentsConsentRevision,
  buildAgentsSnapshot,
  toSessionTreeAuthMethods,
  type BuildAgentsSnapshotInput,
} from "./agentsListing.js";
import type { ListingSlot } from "../host/historyDiscoveryCoordinator.js";

export type AgentsSessionDeps = {
  /** The connection's bound project, undefined until its first bind. */
  projectId(): string | undefined;
  /** The bound project's runtime, undefined when unbound or unknown. */
  runtime(): ProjectRuntime | undefined;
  catalogFor(projectId: string | undefined): readonly CatalogEntry[];
  /** Project-scoped fact hub: a durable grant reaches every tab's snapshot. */
  projectEvents: ProjectEvents;
  now(): number;
  /** Ask the channel to re-project and post this connection's snapshot.
   * `force` posts even when the projection is byte-equal (a refusal answer). */
  requestSnapshot(force?: boolean): void;
};

type RowStatus = { tone: "info" | "error"; text: string; rowId?: string };

/** One expanded agent's operation and its last known host state. */
type Slot = {
  /** Fences late onChange/loadMore continuations after a
   * replace/collapse. */
  token: number;
  operationId: string | undefined;
  state: DiscoveryOperationState | undefined;
  cwd: string;
  launchIdentity: string;
  refreshing: boolean;
  /** A sign-in request is in flight on this slot's operation. */
  authenticating: boolean;
};

export type AgentsSession = {
  snapshot(): Omit<AgentsSnapshot, "rev">;
  validatorState(): AgentsValidatorState;
  recordPosted(rows: readonly AgentsRowView[]): void;
  /** The host-derived reopen plan for one current session row. The
   * method comes only from the persisted capability record; the label matches
   * the VSIX overlay shape. Undefined only when the row left the snapshot. */
  openTarget(agentName: string, cwd: string, sessionId: string): OpenTarget | undefined;
  /** Answer an open outcome on that agent's row (one-shot, forcing the
   * snapshot so the outcome is never deduped away). */
  noteStatus(agentName: string, text: string, tone?: "info" | "error"): void;
  /** Project the page's observed clipboard outcome onto the addressed
   * session row; a row that left the snapshot answers on the agent row. */
  copyResult(intent: Extract<AgentsIntent, { command: "agents/copy-result" }>): void;
  /** Remove exactly one local metadata entry after the inline
   * confirmation. Never touches a chat, an operation, a process or the agent's
   * own record. */
  forget(intent: Extract<AgentsIntent, { command: "agents/forget-session" }>): Promise<void>;
  /** Delete one session at its agent, after both questions were answered. */
  deleteSession(intent: Extract<AgentsIntent, { command: "agents/delete-session" }>): Promise<void>;
  /** An agent-level action supersedes any one-shot row status. */
  clearStatus(agentName: string): void;
  /** A new binding drops what was said about the unbound connection. */
  clearStatuses(): void;
  handle(intent: AgentsIntent): Promise<void>;
  /** Answer a refused agents command: a snapshot plus a one-shot row status. */
  refused(command: string, envelope: Record<string, unknown>): void;
  /** Re-project after a project fact changed: start a now-live expanded
   * agent's listing and release a slot whose agent is no longer live. */
  onFactsChanged(): void;
  /** Release every slot's operation; safe to call more than once. */
  dispose(): Promise<void>;
};

export type OpenTarget = OpenSessionPlan;

function isStaleAction(status: string): boolean {
  return status === "unknown-operation" || status === "stale-agent-definition";
}

function authMethodsOf(state: DiscoveryOperationState | undefined): readonly SessionTreeAuthMethod[] | undefined {
  return state === undefined ? undefined : toSessionTreeAuthMethods(state.authMethods);
}

/** The sessions being deleted, for every tab of the project. Not asked of
 * `runtime.discovery`: that is created only when an agent is first used. */
const deletingIn = new WeakMap<ProjectRuntime, Set<OpenSessionRef>>();
const deletingOf = (runtime: ProjectRuntime | undefined): readonly OpenSessionRef[] =>
  runtime === undefined ? [] : [...deletingIn.get(runtime) ?? []];

export function createAgentsSession(deps: AgentsSessionDeps): AgentsSession {
  const expanded = new Set<string>();
  /** Agents granted while their capabilities were unknown (see liveStateOf). */
  const probeGranted = new Set<string>();
  const slots = new Map<string, Slot>();
  const statuses = new Map<string, RowStatus>();
  let tokenSeq = 0;
  /** Bumped by dispose(): a start/refresh/retry that awaited a release before
   * the dispose must not spawn for the connection that no longer exists. */
  let epoch = 0;
  let lastRows: readonly AgentsRowView[] | undefined;

  /** An untrusted name (a refused envelope, an open of a row that left)
   * is only worth retaining state for when it is a current catalog row. */
  function isListed(agentName: string): boolean {
    return deps.catalogFor(deps.projectId()).some(entry => entry.name === agentName);
  }

  function runtimeOf(): ProjectRuntime | undefined {
    return deps.runtime();
  }

  function openSessionsOf(runtime: ProjectRuntime): OpenSessionRef[] {
    const registry = runtime.application()?.registry;
    if (registry === undefined) return [];
    return openSessionRefsOf(registry);
  }

  /** One agent's live-tier facts, or undefined when it left the catalog. */
  function liveStateOf(agentName: string): { runtime: ProjectRuntime; entry: CatalogEntry; live: boolean } | undefined {
    const runtime = runtimeOf();
    if (runtime === undefined) return undefined;
    const entry = runtime.catalog().find(candidate => candidate.name === agentName);
    if (entry === undefined) return undefined;
    const stores = runtime.stores();
    const caps: SessionCapabilityRecord | undefined = stores.capabilities.get(agentName);
    const consented = runtime.consent.has(agentName, entry.agentDefinition);
    const hasLocal = stores.history
      .snapshot()
      .some(row => row.agentName === agentName && row.cwd === runtime.canonicalDir);
    // An explicit grant with unknown capabilities allows ONE probing listing:
    // its initialize records them and the facts change re-evaluates this to the
    // normal tiers. A plain expand of a consented cold agent still spawns nothing.
    const probe = caps === undefined && consented && probeGranted.has(agentName);
    return { runtime, entry, live: probe || selectTier2Source(caps, consented, hasLocal) === "live" };
  }

  function snapshotInput(statusesApplied: Record<string, AgentsRowAnnotation> | undefined): BuildAgentsSnapshotInput {
    const projectId = deps.projectId();
    const runtime = runtimeOf();
    const catalog = deps.catalogFor(projectId);
    const stores = runtime?.stores();
    const capabilities = stores?.capabilities.snapshot() ?? {};
    const entries: HistoryEntry[] = stores?.history.snapshot() ?? [];
    const consented: Record<string, boolean> = {};
    for (const entry of catalog) {
      consented[entry.name] = runtime?.consent.has(entry.name, entry.agentDefinition) === true;
    }
    const listings: Record<string, ListingSlot> = {};
    const refreshing: Record<string, boolean> = {};
    const authMethods: Record<string, readonly SessionTreeAuthMethod[]> = {};
    const refreshable = new Set(
      catalog.filter(entry => liveStateOf(entry.name)?.live === true).map(entry => entry.name),
    );
    const canonical = runtime?.canonicalDir;
    for (const [agentName, slot] of slots) {
      const state = slot.state;
      if (state !== undefined && state.listing !== undefined && state.cwd === canonical) {
        listings[agentName] = {
          cwd: state.cwd,
          generation: state.generation,
          launchIdentity: slot.launchIdentity,
          state: runtime === undefined ? state.listing : {
            ...state.listing,
            rows: runtime.discovery.withoutDeleted(agentName, state.generation, state.listing.rows),
          },
        };
      }
      if (slot.refreshing) refreshing[agentName] = true;
      const methods = authMethodsOf(state);
      if (methods !== undefined) authMethods[agentName] = methods;
    }
    return {
      catalog,
      historyCwd: canonical,
      capabilities,
      entries,
      openSessions: runtime === undefined ? [] : openSessionsOf(runtime),
      consented,
      listings,
      refreshing,
      deleting: deletingOf(runtime),
      ...(Object.keys(authMethods).length > 0 ? { authMethods } : {}),
      refreshable,
      expanded,
      focusedRowId: null,
      permittedActions: BROWSER_AGENTS_ACTIONS,
      now: deps.now(),
      ...(statusesApplied !== undefined ? { annotations: statusesApplied } : {}),
    };
  }

  /** Apply every one-shot status to its explicit row when that row exists,
   * else the load-more leaf, else the agent row (never a silent
   * drop). */
  function annotateStatuses(base: Omit<AgentsSnapshot, "rev">): Record<string, AgentsRowAnnotation> | undefined {
    if (statuses.size === 0) return undefined;
    const annotations: Record<string, AgentsRowAnnotation> = {};
    const ids = new Set(base.rows.map(row => row.id));
    for (const [agentName, status] of statuses) {
      const loadMoreId = `agent:${agentName}:load-more`;
      const targetId = status.rowId !== undefined && ids.has(status.rowId)
        ? status.rowId
        : ids.has(loadMoreId)
          ? loadMoreId
          : `agent:${agentName}`;
      annotations[targetId] = { status: { tone: status.tone, text: status.text } };
    }
    return annotations;
  }

  function snapshot(): Omit<AgentsSnapshot, "rev"> {
    const base = buildAgentsSnapshot(snapshotInput(undefined));
    const annotations = annotateStatuses(base);
    return annotations === undefined ? base : buildAgentsSnapshot(snapshotInput(annotations));
  }

  function onOperation(agentName: string, token: number, state: DiscoveryOperationState): void {
    const slot = slots.get(agentName);
    // A late event for a replaced, collapsed or foreign slot is inert.
    if (slot === undefined || slot.token !== token) return;
    slot.operationId = state.operationId;
    // The spinner covers the whole listing: only a terminal state (an outcome
    // or a retired operation) ends it. Every event, including the pre-spawn
    // first notification, used to clear it before any snapshot could show it.
    // start() clears it too once the first outcome settles.
    if (state.outcome !== undefined || state.retired) slot.refreshing = false;
    slot.state = state;
    deps.requestSnapshot();
  }

  /** The last posted row carrying this exact triple, if it is still current. */
  function currentSessionRow(agentName: string, cwd: string, sessionId: string): AgentsRowView | undefined {
    const rows = lastRows ?? snapshot().rows;
    return rows.find(row =>
      row.type === "session"
      && row.agentName === agentName
      && row.cwd === cwd
      && row.sessionId === sessionId);
  }

  function copyResult(intent: Extract<AgentsIntent, { command: "agents/copy-result" }>): void {
    const row = currentSessionRow(intent.agentName, intent.cwd, intent.sessionId);
    if (row === undefined) {
      // The host's own row disappeared between click and answer: say so on the
      // agent row instead of claiming a row that is no longer shown.
      statuses.set(intent.agentName, { tone: "error", text: AGENTS_STATUS_TEXT.sessionStale });
    } else {
      statuses.set(intent.agentName, {
        tone: intent.outcome === "copied" ? "info" : "error",
        text: intent.outcome === "copied" ? AGENTS_STATUS_TEXT.copySuccess : AGENTS_STATUS_TEXT.copyFailure,
        rowId: row.id,
      });
    }
    deps.requestSnapshot(true);
  }

  async function forget(intent: Extract<AgentsIntent, { command: "agents/forget-session" }>): Promise<void> {
    const { sessionId, agentName, cwd } = intent;
    // The authority refuses a forget without the full row identity; the browser
    // renderer requires all three before it can send one.
    if (agentName === undefined || cwd === undefined) {
      deps.requestSnapshot(true);
      return;
    }
    // A new row action replaces any prior one-shot status on this agent.
    statuses.delete(agentName);
    const row = currentSessionRow(agentName, cwd, sessionId);
    const runtime = runtimeOf();
    const entry = runtime?.stores().history.entryFor(agentName, cwd, sessionId);
    if (runtime === undefined || row === undefined || row.source !== "local" || entry === undefined) {
      statuses.set(agentName, { tone: "error", text: AGENTS_STATUS_TEXT.forgetStale });
      deps.requestSnapshot(true);
      return;
    }
    // Local metadata only: no chat, operation, process or ACP request. The
    // recorder is the notifying seam, so every other tab bound to this project
    // re-projects instead of keeping the forgotten row.
    runtime.stores().recorder.forget(agentName, cwd, sessionId);
    deps.requestSnapshot(true);
  }

  async function deleteSession({ agentName, cwd, sessionId }: Extract<AgentsIntent, { command: "agents/delete-session" }>): Promise<void> {
    const tell = (tone: RowStatus["tone"], text: string, rowId = `agent:${agentName}`): void => {
      statuses.set(agentName, { tone, text, rowId });
      deps.requestSnapshot(true);
    };
    const runtime = runtimeOf();
    const projectId = deps.projectId();
    // The current facts, not the posted row: a chat may have opened it since.
    const row = snapshot().rows.find(candidate =>
      candidate.type === "session"
      && candidate.agentName === agentName && candidate.cwd === cwd && candidate.sessionId === sessionId);
    if (runtime === undefined || projectId === undefined || row === undefined) return tell("error", AGENTS_STATUS_TEXT.sessionStale);
    statuses.delete(agentName);
    const startEpoch = epoch;
    const stores = runtime.stores();
    const deleting = deletingIn.get(runtime) ?? new Set<OpenSessionRef>();
    deletingIn.set(runtime, deleting);
    // Runs to its end when this tab is gone: the other tabs show the same history.
    const result = await runSessionDeletion({
      ref: { agentName, cwd, sessionId },
      row,
      isOpen: () => runtime.application()?.registry.findBySession(agentName, cwd, sessionId) !== undefined,
      deleting,
      run: () => runtime.discovery.deleteSession(agentName, sessionId),
      kept: { historyAndUnsent: stores.recorder, prompts: stores.prompts },
      changed: () => { deps.projectEvents.publish(projectId, { t: "agents/changed", projectId }); },
    });
    if (startEpoch !== epoch) return;
    if (result.status === "deleted") tell("info", SESSION_DELETION_COPY.done);
    else tell("error", result.reason, row.id);
  }

  async function start(agentName: string): Promise<void> {
    const startEpoch = epoch;
    const live = liveStateOf(agentName);
    if (live === undefined) {
      deps.requestSnapshot();
      return;
    }
    if (!live.live) {
      // Non-live tiers never spawn; the model already renders their rows.
      deps.requestSnapshot();
      return;
    }
    const previous = slots.get(agentName);
    if (previous !== undefined) {
      slots.delete(agentName);
      if (previous.operationId !== undefined) await live.runtime.discovery.release(previous.operationId);
    }
    // The release above can take seconds. Nothing has been spawned yet,
    // so re-validate everything the first check saw before spawning: the
    // session was not disposed or rebound, the row is still expanded, the agent
    // is still live under the current agent definition, and no other start took the slot
    // meanwhile (overwriting it would orphan that operation). Check-then-start
    // below has no await between them, so no child can lose a race afterwards.
    const fresh = epoch === startEpoch && expanded.has(agentName) && !slots.has(agentName)
      ? liveStateOf(agentName)
      : undefined;
    if (fresh === undefined || !fresh.live) {
      deps.requestSnapshot();
      return;
    }
    const { runtime, entry } = fresh;
    const token = ++tokenSeq;
    const slot: Slot = {
      token,
      operationId: undefined,
      state: undefined,
      cwd: runtime.canonicalDir,
      launchIdentity: launchIdentityOf(entry.agentDefinition),
      refreshing: true,
      authenticating: false,
    };
    slots.set(agentName, slot);
    // The first onChange fires synchronously, before the child spawns, so the
    // operation id is recorded host-side before any later action can name it.
    const pending = runtime.discovery.start(agentName, {
      onChange: state => onOperation(agentName, token, state),
    });
    deps.requestSnapshot();
    await pending;
    const current = slots.get(agentName);
    if (current !== undefined && current.token === token) current.refreshing = false;
    deps.requestSnapshot();
  }

  async function releaseSlot(agentName: string): Promise<void> {
    const slot = slots.get(agentName);
    slots.delete(agentName);
    if (slot?.operationId === undefined) return;
    await runtimeOf()?.discovery.release(slot.operationId);
  }

  async function toggle(agentName: string): Promise<void> {
    statuses.delete(agentName);
    if (expanded.has(agentName)) {
      expanded.delete(agentName);
      probeGranted.delete(agentName);
      // Show it at once: an agent can take seconds to end its listing.
      const released = releaseSlot(agentName);
      deps.requestSnapshot();
      await released;
      return;
    }
    expanded.add(agentName);
    await start(agentName);
  }

  async function refresh(agentName: string): Promise<void> {
    const runtime = runtimeOf();
    if (slots.get(agentName) === undefined) {
      // A collapsed live agent has no operation to release: the click expands
      // the row and starts its first listing (start re-validates liveness).
      if (liveStateOf(agentName)?.live === true) {
        statuses.delete(agentName);
        expanded.add(agentName);
        await start(agentName);
        return;
      }
      // Every other tier can never list live, so nothing is re-issued.
      statuses.set(agentName, { tone: "error", text: AGENTS_STATUS_TEXT.listingUnavailable });
      deps.requestSnapshot(true);
      return;
    }
    const refreshEpoch = epoch;
    const released = releaseSlot(agentName);
    deps.requestSnapshot();
    await released;
    if (runtime === undefined || refreshEpoch !== epoch || !expanded.has(agentName)) {
      deps.requestSnapshot();
      return;
    }
    // Refresh is an explicit re-issue: the old op is released above, the new
    // one starts under a fresh token (late events of the old one are fenced).
    await start(agentName);
  }

  async function loadMore(agentName: string): Promise<void> {
    const runtime = runtimeOf();
    const slot = slots.get(agentName);
    if (runtime === undefined || slot === undefined || slot.operationId === undefined) {
      statuses.set(agentName, { tone: "error", text: AGENTS_STATUS_TEXT.listingUnavailable });
      deps.requestSnapshot();
      return;
    }
    const outcome = await runtime.discovery.loadMore(slot.operationId);
    if (isStaleAction(outcome.status) && slots.get(agentName)?.token === slot.token) {
      statuses.set(agentName, { tone: "error", text: AGENTS_STATUS_TEXT.listingUnavailable });
    }
    deps.requestSnapshot();
  }

  async function retry(agentName: string): Promise<void> {
    const runtime = runtimeOf();
    if (slots.get(agentName) === undefined) {
      // Retry is only meaningful for a listing that already started (an
      // errored one); after a collapse the operation is gone.
      statuses.set(agentName, { tone: "error", text: AGENTS_STATUS_TEXT.listingUnavailable });
      deps.requestSnapshot(true);
      return;
    }
    if (runtime === undefined) {
      deps.requestSnapshot();
      return;
    }
    // Retry after an error re-issues the listing on a fresh operation.
    const retryEpoch = epoch;
    const released = releaseSlot(agentName);
    deps.requestSnapshot();
    await released;
    if (retryEpoch !== epoch || !expanded.has(agentName)) {
      deps.requestSnapshot();
      return;
    }
    await start(agentName);
  }

  /** The inline consent grant: the echoed revision must be
   * the CURRENT agent definition's. The grant is applied in memory first (the consent
   * store is synchronous), so for the duration of the durable write any other
   * consumer may already observe it. This session starts its own listing only
   * after the write settles; a failed write withdraws the grant AND releases
   * every operation that started under it, here and in other tabs. */
  async function consent(agentName: string, revision: string): Promise<void> {
    statuses.delete(agentName);
    const live = liveStateOf(agentName);
    if (live === undefined) {
      statuses.set(agentName, { tone: "error", text: AGENTS_STATUS_TEXT.openUnknownAgent });
      deps.requestSnapshot(true);
      return;
    }
    const { runtime, entry } = live;
    if (revision !== agentsConsentRevision(agentName, entry.agentDefinition)) {
      // The command changed between display and click: grant nothing and
      // re-post the block carrying the current facts and revision.
      statuses.set(agentName, { tone: "error", text: AGENTS_STATUS_TEXT.consentSuperseded });
      deps.requestSnapshot(true);
      return;
    }
    if (runtime.consent.has(agentName, entry.agentDefinition)) {
      // A repeated grant is idempotent: consent exists, so no second write and
      // no second operation.
      if (expanded.has(agentName) && slots.get(agentName) === undefined) await start(agentName);
      else deps.requestSnapshot();
      return;
    }
    // The flush can take a while on a failing disk and the connection may
    // unbind or rebind meanwhile: capture what was granted, and where, before
    // the await so the failure path acts on that, not on whatever is bound later.
    const grantEpoch = epoch;
    const grantProject = deps.projectId();
    runtime.consent.grant(agentName, entry.agentDefinition);
    try {
      await runtime.consent.flush();
    } catch {
      runtime.consent.revoke(agentName, entry.agentDefinition);
      // Anything another path started inside the flush window ran on a grant
      // that is now withdrawn. Tell the project the grant was made in first
      // (other tabs' onFactsChanged release theirs, and so does this tab's: the
      // agent is no longer live), regardless of what this connection is bound to
      // now.
      if (grantProject !== undefined) deps.projectEvents.publish(grantProject, { t: "agents/changed", projectId: grantProject });
      // A disposed or rebound session already released and cleared its own
      // state; acting on it now would hit the new binding's listing and status.
      if (grantEpoch === epoch) {
        // releaseSlot drops the slot synchronously; do not make the failure
        // notice wait for the (possibly slow) release itself.
        const release = releaseSlot(agentName).catch(() => undefined);
        statuses.set(agentName, { tone: "error", text: AGENTS_STATUS_TEXT.consentFailed });
        deps.requestSnapshot(true);
        await release;
      }
      return;
    }
    const projectId = deps.projectId();
    if (expanded.has(agentName)) probeGranted.add(agentName);
    if (projectId !== undefined) deps.projectEvents.publish(projectId, { t: "agents/changed", projectId });
    // The publish above may already have started this tab's listing through
    // onFactsChanged; start only when it did not.
    if (expanded.has(agentName) && slots.get(agentName) === undefined) await start(agentName);
    else deps.requestSnapshot();
  }

  /** One explicit sign-in on this slot's own operation. The method
   * id is validated host-side against the operation's advertised agent-type
   * methods; exactly one same-connection retry follows a success, and every
   * continuation is fenced by the slot token. */
  async function authenticate(agentName: string, methodId: string): Promise<void> {
    statuses.delete(agentName);
    const runtime = runtimeOf();
    const slot = slots.get(agentName);
    const methodRowId = `agent:${agentName}:auth-method:${methodId}`;
    if (runtime === undefined || slot === undefined || slot.operationId === undefined) {
      statuses.set(agentName, { tone: "error", text: AGENTS_STATUS_TEXT.listingUnavailable });
      deps.requestSnapshot(true);
      return;
    }
    if (slot.authenticating) {
      // One request per operation; a duplicate click is still answered.
      deps.requestSnapshot(true);
      return;
    }
    slot.authenticating = true;
    const token = slot.token;
    const operationId = slot.operationId;
    try {
      const outcome = await runtime.discovery.authenticate(operationId, methodId);
      if (slots.get(agentName)?.token !== token) return;
      switch (outcome.status) {
        case "ok": {
          const retried = await runtime.discovery.retryAfterAuth(operationId);
          if (slots.get(agentName)?.token !== token) return;
          if (isStaleAction(retried.status)) {
            slots.delete(agentName);
            statuses.set(agentName, { tone: "error", text: AGENTS_STATUS_TEXT.authStale });
          }
          break;
        }
        case "stale-agent-definition":
          // The operation is already retired; drop the slot's reference.
          slots.delete(agentName);
          statuses.set(agentName, { tone: "error", text: AGENTS_STATUS_TEXT.authStale });
          break;
        case "unknown-method":
        case "terminal-method":
        case "unknown-operation":
          statuses.set(agentName, { tone: "error", text: AGENTS_STATUS_TEXT.authStale, rowId: methodRowId });
          break;
        case "failed":
          statuses.set(agentName, { tone: "error", text: AGENTS_STATUS_TEXT.authFailed, rowId: methodRowId });
          break;
      }
    } finally {
      const current = slots.get(agentName);
      if (current !== undefined && current.token === token) current.authenticating = false;
    }
    deps.requestSnapshot(true);
  }

  return {
    snapshot,

    recordPosted(rows) {
      lastRows = rows;
    },

    openTarget(agentName, cwd, sessionId) {
      const rows = lastRows ?? snapshot().rows;
      const row = rows.find(candidate =>
        candidate.type === "session"
        && candidate.agentName === agentName
        && candidate.cwd === cwd
        && candidate.sessionId === sessionId);
      if (row === undefined) return undefined;
      const runtime = deps.runtime();
      if (deletingOf(runtime).some(ref => ref.agentName === agentName && ref.sessionId === sessionId)) return undefined;
      const caps = runtime?.stores().capabilities.get(agentName);
      const historyEntry = runtime?.stores().history.entryFor(agentName, cwd, sessionId);
      const entry = runtime?.catalog().find(candidate => candidate.name === agentName);
      const alreadyOpen = runtime?.application()?.registry.findBySession(agentName, cwd, sessionId) !== undefined;
      return planOpenSession({
        ref: { agentName, cwd, sessionId },
        capabilities: caps,
        historyEntry,
        alreadyOpen,
        entry,
        consented: entry !== undefined && runtime !== undefined && runtime.consent.has(entry.name, entry.agentDefinition),
      });
    },

    noteStatus(agentName, text, tone = "error") {
      // A name that is not a current row has nothing to annotate and must not
      // grow this connection's retained state.
      if (isListed(agentName)) statuses.set(agentName, { tone, text });
      deps.requestSnapshot(true);
    },

    copyResult,

    forget,

    deleteSession,

    clearStatus(agentName) {
      statuses.delete(agentName);
    },

    clearStatuses() {
      statuses.clear();
    },

    validatorState() {
      const rows = lastRows ?? snapshot().rows;
      const agentNames = new Set<string>();
      const sessionRows: AgentsSessionRowFacts[] = [];
      for (const row of rows) {
        if (row.agentName === undefined) continue;
        if (row.type === "agent") agentNames.add(row.agentName);
        if (row.type === "session" && row.cwd !== undefined && row.sessionId !== undefined) {
          sessionRows.push({ agentName: row.agentName, cwd: row.cwd, sessionId: row.sessionId });
        }
      }
      return {
        agentNames: [...agentNames],
        sessionIds: [...new Set(sessionRows.map(row => row.sessionId))],
        sessionRows,
      };
    },

    async handle(intent) {
      switch (intent.command) {
        case "agents/toggle-expand":
          return toggle(intent.agentName);
        case "agents/refresh":
          statuses.delete(intent.agentName);
          return refresh(intent.agentName);
        case "agents/load-more":
          statuses.delete(intent.agentName);
          return loadMore(intent.agentName);
        case "agents/retry":
          statuses.delete(intent.agentName);
          return retry(intent.agentName);
        case "agents/consent":
          return consent(intent.agentName, intent.revision ?? "");
        case "agents/authenticate":
          return authenticate(intent.agentName, intent.methodId ?? "");
        default:
          deps.requestSnapshot();
          return;
      }
    },

    refused(command, envelope) {
      const agentName = typeof envelope.agentName === "string" && envelope.agentName.length <= 256
        ? envelope.agentName
        : undefined;
      if (agentName !== undefined && isListed(agentName)) {
        const bound = deps.projectId();
        const claimed = typeof envelope.projectId === "string" && envelope.projectId.length > 0
          ? envelope.projectId
          : undefined;
        // A binding refusal says so: no listing went stale.
        const text = claimed === undefined && bound === undefined
          ? AGENTS_STATUS_TEXT.noProject
          : claimed !== undefined && claimed !== bound
          ? AGENTS_STATUS_TEXT.projectNotConnected
          : command === "agents/copy-result"
          ? AGENTS_STATUS_TEXT.sessionStale
          : command === "agents/forget-session"
            ? AGENTS_STATUS_TEXT.forgetStale
          : AGENTS_STATUS_TEXT.listingUnavailable;
        statuses.set(agentName, { tone: "error", text });
      }
      // A refusal is always answered — never deduped away.
      deps.requestSnapshot(true);
    },

    onFactsChanged() {
      for (const agentName of [...expanded]) {
        const live = liveStateOf(agentName)?.live === true;
        const slot = slots.get(agentName);
        if (live) {
          if (slot === undefined) void start(agentName).catch(() => undefined);
        } else if (slot !== undefined) {
          void releaseSlot(agentName).catch(() => undefined);
        }
      }
    },

    async dispose() {
      epoch += 1;
      const runtime = deps.runtime();
      const releases: Promise<void>[] = [];
      for (const slot of slots.values()) {
        if (slot.operationId === undefined) continue;
        releases.push(runtime === undefined
          ? Promise.resolve()
          : runtime.discovery.release(slot.operationId).catch(() => undefined));
      }
      slots.clear();
      expanded.clear();
      probeGranted.clear();
      statuses.clear();
      await Promise.all(releases);
    },
  };
}
