// The history-folder/discovery coordinator. ONE owner of
// the effective history folder (override > setting > single workspace
// folder), the folder-transition generation, per-agent listing state and
// refresh markers. Every effective-folder change — explicit choice, settings
// edit, workspace-folder event — routes through the same transition: revoke
// old work synchronously BEFORE any refresh or await, bump the generation,
// then refresh eligible branches. vscode-free — all host seams are injected;
// the extension only wires events and commands (thin adapters).

import type { AgentDefinition } from "../connection/spawnTypes.js";
import { createDeletedSessions } from "../discovery/deletedSessions.js";
import type { DiscoveryTarget } from "../discovery/discoveryIdentity.js";
import { launchIdentityOf, sameDiscoveryTarget } from "../discovery/discoveryIdentity.js";
import { reconcileCompleteSweep } from "../discovery/discoveryReconcile.js";
import {
  reduceListingEvent,
  type DiscoveryEvent,
  type LiveListingState,
} from "../discovery/discoveryListing.js";
import type { Log } from "../util/log.js";
import { entryFor } from "../discovery/catalog.js";
import { setOwnValue } from "../storage/dictionary.js";

type HistoryFolderSource = "override" | "setting" | "workspace-folder" | "none";
type HistoryFolder = { cwd: string | undefined; source: HistoryFolderSource };

/** The RPC/process owner (discoveryListing) as seen by the coordinator. */
type CoordinatorListingApi = {
  expand(target: DiscoveryTarget, agentDefinition: AgentDefinition): Promise<unknown>;
  loadMore(agentName: string, cwd: string): Promise<unknown>;
  closeBranch(agentName: string, cwd: string): void;
  /** Same-connection retry after agent-type auth. */
  retryAfterAuth(agentName: string, cwd: string): Promise<unknown>;
  authenticate(agentName: string, cwd: string, methodId: string): Promise<void>;
  authMethods(agentName: string, cwd: string): Array<{ type: "agent" | "terminal"; id: string; name: string; description?: string; args?: string[]; env?: Record<string, string> }>;
};

type HistoryDiscoveryDeps = {
  /** schaltpult.defaultWorkingDirectory (empty/undefined = not set). */
  readSetting(): string | undefined;
  /** Current workspace folder paths (single-folder workspaces only count). */
  workspaceFolderPaths(): string[];
  catalog(): Array<{ name: string; agentDefinition: AgentDefinition }>;
  /** Capability-cache + consent gate — gates the expand INTENT only; the
   * listing service re-checks before spawn. */
  sessionListCapable(agentName: string): boolean;
  listing: CoordinatorListingApi;
  /** Clean, cwd-filtered, error-free sweep-end reconciliation. */
  reconcile(input: {
    agentName: string;
    cwd: string;
    sessions: Array<{ sessionId: string }>;
    complete: boolean;
    cwdFiltered: boolean;
    errorFree: boolean;
  }): void;
  refreshTree(): void;
  log: Log;
  /** Membership lookups for action validation (Task 2). */
  hasLocalEntry(agentName: string, cwd: string, sessionId: string): boolean;
  /** The sessions open in a chat: a listing answered before one began lacks it. */
  openSessionIds(agentName: string, cwd: string): readonly string[];
};

/** One agent's visible listing bound to its owning target (truth 1). */
export type ListingSlot = {
  cwd: string;
  generation: number;
  launchIdentity: string;
  state: LiveListingState;
};

const EMPTY_STATE: LiveListingState = {
  status: "loading", rows: [], nextCursor: null, error: undefined, loadingMore: false,
};

export function createHistoryDiscoveryCoordinator(deps: HistoryDiscoveryDeps): {
  effectiveFolder(): HistoryFolder;
  historyCwd(): string | undefined;
  /** Explicit user folder choice — the authoritative override (truth 3). */
  chooseFolder(dir: string): void;
  onSettingChanged(): void;
  onWorkspaceFoldersChanged(): void;
  /** agent definition identity changes invalidate applicable listings. */
  onCatalogChanged(): void;
  /** Consent for `agentName` was granted: a listing the consent gate held
   * back starts now — the catalog and capability gates still apply. */
  onConsentGranted(agentName: string): void;
  expandAgent(agentName: string): void;
  collapseAgent(agentName: string): void;
  refreshAgent(agentName?: string): void;
  /** Start a listing for `agentName` only when none — in flight or settled —
   * owns its CURRENT target: a transition that unblocks an existing intent
   * never re-runs a settled branch. */
  ensureListing(agentName: string): void;
  /** Consumes listing events — only the CURRENT target's events apply. */
  handleEvent(target: DiscoveryTarget, event: DiscoveryEvent): void;
  /** The agent deleted this session: its row goes without a new listing, and a
   * page still on its way does not bring it back. */
  dropSession(agentName: string, sessionId: string): void;
  snapshotListings(): Record<string, ListingSlot>;
  refreshingSnapshot(): Record<string, boolean>;
  /** Task 2 action gate: does (agentName, cwd) identify the current target? */
  isCurrentTarget(agentName: string, cwd: string): boolean;
  /** Task 2 action gate: is (agentName, cwd, sessionId) a member of the
   * CURRENT target (live listing rows, local store, or an open chat)? */
  openSessionAllowed(agentName: string, cwd: string, sessionId: string): boolean;
  targetFor(agentName: string, cwd: string): DiscoveryTarget | undefined;
  ownsTarget(target: DiscoveryTarget): boolean;
  loadMoreAction(agentName: string, cwd: string): void;
  authenticateAction(agentName: string, cwd: string): Promise<void>;
  authMethodsFor(agentName: string, cwd: string): Array<{ type: "agent" | "terminal"; id: string; name: string; description?: string; args?: string[]; env?: Record<string, string> }>;
} {
  let override: string | undefined;
  let generation = 0;
  /** `listing` numbers the listing whose pages arrive in this slot. */
  const listings = new Map<string, { target: DiscoveryTarget; state: LiveListingState; listing: number }>();
  let listingSeq = 0;
  const deleted = createDeletedSessions();
  const refreshing = new Set<string>();
  const computeFolder = (): HistoryFolder => {
    if (override !== undefined) return { cwd: override, source: "override" };
    const setting = deps.readSetting();
    if (typeof setting === "string" && setting.length > 0) return { cwd: setting, source: "setting" };
    const folders = deps.workspaceFolderPaths();
    if (folders.length === 1) return { cwd: folders[0], source: "workspace-folder" };
    return { cwd: undefined, source: "none" };
  };
  // The folder the current listings were built under. Host inputs (setting,
  // workspace folders) may ALREADY have changed when a change event arrives —
  // prev is remembered, never recomputed from mutated state.
  let lastKnown: HistoryFolder = computeFolder();
  const effectiveFolder = (): HistoryFolder => computeFolder();

  const revokeAgent = (agentName: string, cwd: string | undefined): void => {
    if (cwd === undefined) return;
    deps.listing.closeBranch(agentName, cwd);
    const slot = listings.get(agentName);
    if (slot !== undefined && slot.target.cwd === cwd) listings.delete(agentName);
    refreshing.delete(agentName);
  };

  /** The discovery target a listing for `agentName` would own right now. */
  const currentTarget = (agentName: string): { entry: { agentDefinition: AgentDefinition }; target: DiscoveryTarget } | undefined => {
    const cwd = effectiveFolder().cwd;
    const entry = entryFor(deps.catalog(), agentName);
    if (cwd === undefined || entry === undefined) return undefined;
    return {
      entry,
      target: { agentName, cwd, generation, launchIdentity: launchIdentityOf(entry.agentDefinition) },
    };
  };

  const startListing = (agentName: string): void => {
    const current = currentTarget(agentName);
    if (current === undefined || !deps.sessionListCapable(agentName)) return;
    // Seed the owning slot so handleEvent can validate membership; duplicate
    // intents against the same target never reset accumulated state.
    const existing = listings.get(agentName);
    if (existing === undefined || !sameDiscoveryTarget(existing.target, current.target)) {
      listings.set(agentName, { target: current.target, state: { ...EMPTY_STATE }, listing: ++listingSeq });
    }
    deps.listing
      .expand(current.target, current.entry.agentDefinition)
      .catch((error) => deps.log.error(`historyDiscovery: expand failed: ${String(error)}`));
  };

  const ensureListing = (agentName: string): void => {
    const current = currentTarget(agentName);
    const existing = listings.get(agentName);
    if (
      current !== undefined
      && existing !== undefined
      && sameDiscoveryTarget(existing.target, current.target)
    ) return;
    startListing(agentName);
  };

  /** The ONE transition for every effective-folder change (truth 2):
   * revoke old work synchronously BEFORE refresh, then re-list eligible. */
  const transition = (mutate: () => void): HistoryFolder => {
    const prev = lastKnown;
    mutate();
    const cur = computeFolder();
    lastKnown = cur;
    if (prev.cwd !== cur.cwd) {
      generation += 1;
      for (const e of deps.catalog()) revokeAgent(e.name, prev.cwd);
    }
    deps.refreshTree();
    if (prev.cwd !== cur.cwd) {
      for (const e of deps.catalog()) {
        if (deps.sessionListCapable(e.name)) startListing(e.name);
      }
    }
    return cur;
  };

  const refreshNames = (agentName?: string): string[] =>
    agentName !== undefined
      ? [agentName]
      : deps.catalog().filter((e) => deps.sessionListCapable(e.name)).map((e) => e.name);

  const isCurrentTarget = (agentName: string, cwd: string): boolean => {
    const slot = listings.get(agentName);
    return slot !== undefined && slot.target.cwd === cwd && effectiveFolder().cwd === cwd;
  };

  return {
    effectiveFolder,
    historyCwd: () => effectiveFolder().cwd,

    chooseFolder(dir) {
      transition(() => {
        override = dir;
      });
    },
    onSettingChanged() {
      transition(() => {});
    },
    onWorkspaceFoldersChanged() {
      transition(() => {});
    },

    onCatalogChanged() {
      const catalog = deps.catalog();
      const names = new Set(catalog.map((e) => e.name));
      for (const [name, slot] of [...listings]) {
        if (!names.has(name)) revokeAgent(name, slot.target.cwd);
      }
      for (const name of [...refreshing]) {
        if (!names.has(name)) refreshing.delete(name);
      }
      for (const e of catalog) {
        const slot = listings.get(e.name);
        if (slot !== undefined && slot.target.launchIdentity !== launchIdentityOf(e.agentDefinition)) {
          revokeAgent(e.name, slot.target.cwd);
        }
      }
      deps.refreshTree();
      for (const name of refreshNames()) startListing(name);
    },

    onConsentGranted(agentName) {
      startListing(agentName);
      deps.refreshTree();
    },

    expandAgent(agentName) {
      startListing(agentName);
    },
    collapseAgent(agentName) {
      const cwd = effectiveFolder().cwd;
      if (cwd !== undefined) deps.listing.closeBranch(agentName, cwd);
      refreshing.delete(agentName);
      deps.refreshTree();
    },
    refreshAgent(agentName) {
      for (const name of refreshNames(agentName)) {
        const cwd = effectiveFolder().cwd;
        if (cwd !== undefined) deps.listing.closeBranch(name, cwd);
        listings.delete(name);
        refreshing.delete(name);
        startListing(name);
      }
      deps.refreshTree();
    },
    ensureListing,

    handleEvent(target, event) {
      const slot = listings.get(target.agentName);
      // A stale target (old folder, generation or agent definition) is inert —
      // ownership is NEVER inferred from the current global folder.
      if (slot === undefined || !sameDiscoveryTarget(slot.target, target)) return;
      if (event.type === "start") slot.listing = ++listingSeq;
      const state = reduceListingEvent(slot.state, event);
      slot.state = { ...state, rows: deleted.prune(target.agentName, slot.listing, state.rows) };
      if (event.type === "complete") {
        reconcileCompleteSweep({
          history: deps,
          agentName: target.agentName,
          cwd: target.cwd,
          rows: slot.state.rows,
          openSessionIds: deps.openSessionIds(target.agentName, target.cwd),
        });
      }
      if (event.type === "start" || event.type === "loadMoreFetching") {
        refreshing.add(target.agentName);
      }
      if (
        event.type === "page" || event.type === "complete"
        || event.type === "error" || event.type === "cancelled"
      ) {
        refreshing.delete(target.agentName);
      }
      deps.refreshTree();
    },

    dropSession(agentName, sessionId) {
      deleted.add(agentName, sessionId, listingSeq);
      const slot = listings.get(agentName);
      if (slot === undefined) return;
      slot.state = { ...slot.state, rows: deleted.prune(agentName, slot.listing, slot.state.rows) };
    },

    snapshotListings() {
      const out: Record<string, ListingSlot> = {};
      for (const [name, slot] of listings) {
        setOwnValue(out, name, {
          cwd: slot.target.cwd,
          generation: slot.target.generation,
          launchIdentity: slot.target.launchIdentity,
          state: slot.state,
        });
      }
      return out;
    },
    refreshingSnapshot() {
      return Object.fromEntries([...refreshing].map((n) => [n, true]));
    },

    isCurrentTarget,
    openSessionAllowed(agentName, cwd, sessionId) {
      if (effectiveFolder().cwd !== cwd) return false;
      const slot = listings.get(agentName);
      const liveMember = slot !== undefined
        && slot.target.cwd === cwd
        && slot.state.rows.some((r) => r.sessionId === sessionId);
      return liveMember
        || deps.hasLocalEntry(agentName, cwd, sessionId)
        || deps.openSessionIds(agentName, cwd).includes(sessionId);
    },
    /** The live slot's full target for (agentName, cwd). */
    targetFor(agentName, cwd) {
      const slot = listings.get(agentName);
      return slot !== undefined && slot.target.cwd === cwd ? slot.target : undefined;
    },
    /** Exact-target ownership (folder+generation+agent definition). */
    ownsTarget(target) {
      const slot = listings.get(target.agentName);
      return slot !== undefined && sameDiscoveryTarget(slot.target, target);
    },
    loadMoreAction(agentName, cwd) {
      if (!isCurrentTarget(agentName, cwd)) return;
      deps.listing
        .loadMore(agentName, cwd)
        .catch((error) => deps.log.error(`historyDiscovery: loadMore failed: ${String(error)}`));
    },
    async authenticateAction(agentName, cwd) {
      if (!isCurrentTarget(agentName, cwd)) return;
      // The caller authenticates on the parked
      // connection; the retry runs THERE — no re-spawn, no fresh initialize.
      await deps.listing.retryAfterAuth(agentName, cwd);
    },
    authMethodsFor(agentName, cwd) {
      if (!isCurrentTarget(agentName, cwd)) return [];
      return deps.listing.authMethods(agentName, cwd);
    },
  };
}
