// The pure, vscode-free Agents
// tree model. Identical state input produces identical rows (purity is pinned
// by test). Tier 1 = one row per catalog agent; tier 2 selects its source
// from the capability cache + consent: live session/list rows
// (exclusive), local-store rows, an honest state leaf, or the
// consent leaf. All strings verbatim from the UI spec.

import { LOADING_MORE_LABEL } from "../agentsView/contract.js";
import { COMMAND_COPY, withEllipsis } from "../presentation/commandCopy.js";
import { truncateWithEllipsis } from "../util/truncate.js";
import type { HistoryEntry } from "../chat/historyStore.js";
import type { SessionCapabilityRecord } from "../discovery/capabilityCache.js";
import { canReplay } from "../protocol/peer.js";
import type { LiveListingState, RemoteSessionInfo } from "../discovery/discoveryListing.js";
import type { ListingSlot } from "../host/historyDiscoveryCoordinator.js";
import { basename, relativeTime } from "../util/format.js";
import { getOwnValue } from "../storage/dictionary.js";
import {
  BROWSER_SESSION_TREE_VIEW,
  NATIVE_SESSION_TREE_VIEW,
  PAGE_ERROR_LABEL,
  type HintExtras,
  type SessionTreeView,
} from "./browserHints.js";


/** Tree label cap — 60 UTF-16 code units, single U+2026 marker. */
export const TREE_LABEL_CAP = 60;

/** Tree hint labels — the visible copy of the model, shared with its tests. */
export const SESSION_TREE_COPY = {
  loading: "Loading…",
  loadHistoryFailed: "Couldn't load history",
  authenticationRequired: "Authentication required",
  noSessionsForFolder: "No sessions for this folder",
  loadMore: withEllipsis(COMMAND_COPY["history.loadMore"].short),
  loadingMore: LOADING_MORE_LABEL,
  pageError: PAGE_ERROR_LABEL,
  chooseHistoryFolder: "Choose a history folder to list sessions",
  grantAccess: "Grant access…",
  historyUnavailable: "History unavailable",
  noHistoryYet: "No history yet",
} as const;

/** Human source labels + shared help, appended to row tooltips. */
const HISTORY_SOURCE_LIVE = "Source: Agent-listed history";
const HISTORY_SOURCE_LOCAL = "Source: Local history";
export const HISTORY_HELP = "Local history is stored by this editor; agent-listed history comes from the agent's session list.";

type SessionTreeAgent = {
  name: string;
  displayName: string;
  /** Browser-only: the agent definition executable shown as the agent row description. */
  executable?: string;
  /** Browser-only: literal agent definition args (terminal-method tooltips only). */
  args?: readonly string[];
};
export type OpenSessionRef = { agentName: string; cwd: string; sessionId: string };
/** Where a session row came from: the local store or the agent's live listing. */
export type SessionRowSource = "local" | "live";
/** One session row reference with its typed source — the shared argument of
 * the history commands and the webview actions. */
export type SessionRowRef = OpenSessionRef & { source: SessionRowSource };

/** The open-session refs of a chat registry: one per chat with a non-empty
 * session id (a provisional chat has none yet; an empty id is never included). */
export function openSessionRefsOf(registry: {
  all(): readonly { agentName: string; cwd: string; chat: { state(): { sessionId?: string } } }[];
}): OpenSessionRef[] {
  const out: OpenSessionRef[] = [];
  for (const entry of registry.all()) {
    const sessionId = entry.chat.state().sessionId;
    if (typeof sessionId === "string" && sessionId.length > 0) {
      out.push({ agentName: entry.agentName, cwd: entry.cwd, sessionId });
    }
  }
  return out;
}

/** The sessions open in a chat for one agent and folder. */
export function openSessionIdsOf(registry: Parameters<typeof openSessionRefsOf>[0] | undefined, agentName: string, cwd: string): string[] {
  return (registry === undefined ? [] : openSessionRefsOf(registry))
    .filter(ref => ref.agentName === agentName && ref.cwd === cwd)
    .map(ref => ref.sessionId);
}

export type SessionTreeState = {
  /** Catalog order (stable membership). */
  agents: SessionTreeAgent[];
  /** The visibly selected history folder (undefined = none resolved). */
  historyCwd: string | undefined;
  /** Cached per-agent session capabilities. */
  capabilities: Record<string, SessionCapabilityRecord>;
  /** Full local-store snapshot; the model filters per (agentName, cwd). */
  entries: HistoryEntry[];
  /** Live open chats by session identity (drives the open-in-Chat suffix). */
  openSessions: OpenSessionRef[];
  /** Consent per agent name (gates only the discovery spawn). */
  consented: Record<string, boolean>;
  /** Host-lifetime last-known live listings per agent name, each
   * bound to its owning discovery target (folder + generation + agent definition). */
  listings: Record<string, ListingSlot>;
  /** Background discovery refresh in flight (agent-row spinner). */
  refreshing: Record<string, boolean>;
  /** Sessions whose agent is deleting them right now. */
  deleting?: readonly OpenSessionRef[];
  /** Injected clock — keeps the model pure/deterministic under test. */
  now: number;
  /** Additive browser switch: enables the browser-only row facts.
   * Absent ⇒ exactly the shipped native projection. */
  browser?: boolean;
  /** Browser-only advertised auth methods per agent. Env values are never
   * carried — only the variable NAMES. */
  authMethods?: Record<string, readonly SessionTreeAuthMethod[]>;
};

/** Browser-only advertised sign-in method (AuthMethodView minus env values). */
export type SessionTreeAuthMethod = {
  id: string;
  name: string;
  type: "agent" | "terminal";
  description?: string;
  args?: readonly string[];
  envNames?: readonly string[];
};

/** Tier-2 display source — keyed off the persisted capability
 * cache + consent only; never a probe spawn. */
type Tier2Source = "live" | "local" | "consent" | "unavailable" | "cold";

export function selectTier2Source(
  caps: SessionCapabilityRecord | undefined,
  consented: boolean,
  hasLocalEntries: boolean,
): Tier2Source {
  if (caps === undefined) return hasLocalEntries ? "local" : "cold";
  if (caps.sessionList) return consented ? "live" : "consent";
  if (canReplay(caps) || caps.sessionResume) return "local";
  return "unavailable";
}

type SessionRow =
  | {
      type: "agent";
      id: string;
      agentName: string;
      label: string;
      description: string | undefined;
      tooltip: string;
      icon: "$(robot)" | "$(sync~spin)";
      contextValue: "acpAgent";
    }
  | {
      type: "session";
      id: string;
      agentName: string;
      cwd: string;
      sessionId: string;
      /** Final label incl. the " (open in Chat)" suffix when open. */
      label: string;
      description: string;
      tooltip: string;
      icon: "$(comment-discussion)";
      contextValue: "acpSession.local" | "acpSession.live";
      /** Display source — local store or the exclusive live listing. */
      source: "local" | "live";
      /** Suffix-carrying reopen capability per the cached advertisement. */
      reopen: "load" | "resume" | "none";
      openInChat: boolean;
    }
  | {
      type: "hint";
      id: string;
      label: string;
      contextValue: "acpHint";
      icon: "$(info)" | "$(circle-slash)" | "$(loading~spin)" | "$(error)" | "$(key)" | "$(shield)" | "$(chevron-down)";
      /** Hint leaves are non-expandable and act on click. */
      command: string | undefined;
      /** Command arguments (tree-scoped targets — never another chat's chatId). */
      args?: unknown[];
      tooltip: string | undefined;
      /** Structured hint state; the browser projection attaches descriptions. */
      hintKind?: string;
      description?: string;
      /** Agent-type discovery auth method id. */
      methodId?: string;
    };

export type AgentNode = SessionRow & {
  type: "agent";
  children: SessionRow[];
  /** Tier-2 source selected for the visible folder (browser projection). */
  tier2Source?: Tier2Source;
};

type SessionHintRow = Extract<SessionRow, { type: "hint" }>;
type SessionItemRow = Extract<SessionRow, { type: "session" }>;

type HintBase = Pick<SessionHintRow, "id" | "label" | "contextValue" | "icon" | "command" | "tooltip">;
type HintRowExtras = HintExtras & { readonly args?: unknown[]; readonly methodId?: string };

/** One hint leaf with optional extras; undefined fields are omitted. */
function hintRow(base: HintBase, extras: HintRowExtras = {}): SessionHintRow {
  return {
    type: "hint",
    ...base,
    ...(extras.hintKind !== undefined ? { hintKind: extras.hintKind } : {}),
    ...(extras.description !== undefined ? { description: extras.description } : {}),
    ...(extras.args !== undefined ? { args: extras.args } : {}),
    ...(extras.methodId !== undefined ? { methodId: extras.methodId } : {}),
  };
}

type SessionRowInput = {
  readonly source: SessionRowSource;
  readonly agentName: string;
  readonly cwd: string;
  readonly sessionId: string;
  readonly label: string;
  readonly open: boolean;
  readonly description: string;
  readonly tooltip: string;
  readonly reopen: "load" | "resume" | "none";
};

/** One session row, shared by the live-listing and local-store sources. */
function sessionRowOf(input: SessionRowInput): SessionItemRow {
  return {
    type: "session",
    id: `session:${input.agentName}:${input.cwd}:${input.sessionId}`,
    agentName: input.agentName,
    cwd: input.cwd,
    sessionId: input.sessionId,
    label: input.open ? `${input.label} (open in Chat)` : input.label,
    description: input.description,
    tooltip: input.tooltip,
    icon: "$(comment-discussion)",
    contextValue: input.source === "live" ? "acpSession.live" : "acpSession.local",
    source: input.source,
    reopen: input.reopen,
    openInChat: input.open,
  };
}

/** Truncate at `cap` UTF-16 code units with a single U+2026 — never ASCII dots. */
export function truncateLabel(text: string, cap: number = TREE_LABEL_CAP): string {
  return truncateWithEllipsis(text, cap);
}

/** Label precedence: title → firstPrompt (≤60) → `Session {id[0..8]}`. */
export function sessionLabel(entry: Pick<HistoryEntry, "sessionId" | "title" | "firstPrompt">): string {
  if (entry.title !== undefined && entry.title.length > 0) return truncateLabel(entry.title);
  if (entry.firstPrompt !== undefined && entry.firstPrompt.length > 0) {
    return truncateLabel(entry.firstPrompt);
  }
  return `Session ${entry.sessionId.slice(0, 8)}`;
}

/** Short cwd for the agent-row description: basename, path-separator agnostic. */
export function shortCwd(cwd: string): string {
  return basename(cwd.replace(/[\\/]+$/, "")) || cwd;
}

/** Forget Session confirmation copy — verbatim. */
export function forgetConfirmation(label: string): string {
  return `Forget '${label}' from local history? The agent's own record is not deleted.`;
}

function isOpen(openSessions: OpenSessionRef[], agentName: string, cwd: string, sessionId: string): boolean {
  return openSessions.some(
    (o) => o.agentName === agentName && o.cwd === cwd && o.sessionId === sessionId,
  );
}

/** Reopen capability per the cached advertisement (suffixes).
 * The host derives every reopen method from this one function. */
export function reopenOf(caps: SessionCapabilityRecord | undefined): "load" | "resume" | "none" {
  if (canReplay(caps)) return "load";
  if (caps?.sessionResume) return "resume";
  return "none";
}

/** One suffix only — "Cannot reopen" wins on list-only rows. */
function descriptionSuffix(reopen: "load" | "resume" | "none"): string {
  if (reopen === "none") return " — Cannot reopen";
  if (reopen === "resume") return " — Earlier messages unavailable";
  return "";
}

/** Reopen-unavailable rows explain the limitation in the
 * accessible tooltip, not only the compact description suffix. */
function reopenLimitation(reopen: "load" | "resume" | "none"): string {
  return reopen === "none" ? "\nReopening this session is not supported by this agent." : "";
}

function liveRows(
  agent: SessionTreeAgent,
  cwd: string,
  listing: LiveListingState,
  caps: SessionCapabilityRecord | undefined,
  openSessions: OpenSessionRef[],
  now: number,
  view: SessionTreeView,
  authMethods: readonly SessionTreeAuthMethod[] | undefined,
): SessionRow[] {
  if (listing.status === "loading" && listing.rows.length === 0) {
    return [hintRow({
      id: `agent:${agent.name}:loading`,
      label: SESSION_TREE_COPY.loading,
      contextValue: "acpHint",
      icon: "$(loading~spin)",
      command: undefined,
      tooltip: undefined,
    }, view.hintExtras("loading"))];
  }
  if (listing.status === "error") {
    // A page error after rows arrived keeps every accumulated row and appends
    // one trailing retry leaf (browser view); a first-page error stays one leaf.
    if (view.pageErrorKeepsRows && listing.rows.length > 0) {
      const kept = liveSessionRows(agent, cwd, listing.rows, caps, openSessions, now);
      kept.push(hintRow({
        id: `agent:${agent.name}:error`,
        label: view.pageErrorLabel,
        contextValue: "acpHint",
        icon: "$(error)",
        command: "schaltpult.refreshSessions",
        tooltip: undefined,
      }, { ...view.hintExtras("pageError"), args: [{ agentName: agent.name, cwd }] }));
      return kept;
    }
    return [hintRow({
      id: `agent:${agent.name}:error`,
      label: SESSION_TREE_COPY.loadHistoryFailed,
      contextValue: "acpHint",
      icon: "$(error)",
      command: "schaltpult.refreshSessions",
      tooltip: undefined,
    }, { ...view.hintExtras("error"), args: [{ agentName: agent.name, cwd }] })];
  }
  if (listing.status === "auth") {
    if (view.authMethodRows) {
      const intro = hintRow({
        id: `agent:${agent.name}:auth`,
        label: SESSION_TREE_COPY.authenticationRequired,
        contextValue: "acpHint",
        icon: "$(key)",
        command: undefined,
        tooltip: undefined,
      }, view.hintExtras("auth"));
      const methods = (authMethods ?? []).map((method): SessionRow => {
        if (method.type === "terminal") {
          // Literal executable + agent definition args + method args + cwd + env NAMES.
          const args = [...(agent.args ?? []), ...(method.args ?? [])].join(" ");
          const env = (method.envNames ?? []).join(", ");
          return hintRow({
            id: `agent:${agent.name}:auth-method:${method.id}`,
            label: method.name,
            contextValue: "acpHint",
            icon: "$(key)",
            command: undefined,
            tooltip: `${agent.executable ?? agent.name}\n${args}\n${cwd}\n${env}`,
          }, {
            hintKind: "authMethod",
            description: view.terminalMethodDescription,
          });
        }
        return hintRow({
          id: `agent:${agent.name}:auth-method:${method.id}`,
          label: method.name,
          contextValue: "acpHint",
          icon: "$(key)",
          command: "schaltpult.treeAuthenticate",
          tooltip: undefined,
        }, {
          hintKind: "authMethod",
          description: view.methodDescription(method.description),
          args: [{ agentName: agent.name, cwd }],
          methodId: method.id,
        });
      });
      return [intro, ...methods];
    }
    return [hintRow({
      id: `agent:${agent.name}:auth`,
      label: SESSION_TREE_COPY.authenticationRequired,
      contextValue: "acpHint",
      icon: "$(key)",
      command: "schaltpult.treeAuthenticate",
      tooltip: undefined,
    }, { ...view.hintExtras("auth"), args: [{ agentName: agent.name, cwd }] })];
  }
  const rows = liveSessionRows(agent, cwd, listing.rows, caps, openSessions, now);
  // The live-empty hint and the cursor-dependent pagination
  // leaf COEXIST — an empty accumulated listing with a next cursor keeps the
  // actionable Load more as the final child. When rows arrive only this
  // empty hint disappears (the exclusive live display is preserved).
  if (rows.length === 0) {
    rows.push(hintRow({
      id: `agent:${agent.name}:live-empty`,
      label: SESSION_TREE_COPY.noSessionsForFolder,
      contextValue: "acpHint",
      icon: "$(info)",
      command: undefined,
      tooltip: undefined,
    }, view.hintExtras("live-empty")));
  }
  if (listing.nextCursor !== null) {
    rows.push(hintRow({
      id: `agent:${agent.name}:load-more`,
      label: listing.loadingMore ? SESSION_TREE_COPY.loadingMore : SESSION_TREE_COPY.loadMore,
      contextValue: "acpHint",
      icon: "$(chevron-down)",
      command: "schaltpult.loadMoreSessions",
      tooltip: undefined,
    }, { ...view.hintExtras("load-more"), args: [{ agentName: agent.name, cwd }] }));
  }
  return rows;
}

/** One live session/list row per advertised session (page order preserved). */
function liveSessionRows(
  agent: SessionTreeAgent,
  cwd: string,
  infos: readonly RemoteSessionInfo[],
  caps: SessionCapabilityRecord | undefined,
  openSessions: OpenSessionRef[],
  now: number,
): SessionRow[] {
  const reopen = reopenOf(caps);
  return infos.map((info: RemoteSessionInfo): SessionRow => {
    const baseLabel = info.title !== undefined && info.title.length > 0
      ? truncateLabel(info.title)
      : `Session ${info.sessionId.slice(0, 8)}`;
    const open = isOpen(openSessions, agent.name, cwd, info.sessionId);
    const rel = info.lastActiveAt !== undefined ? relativeTime(info.lastActiveAt, now) : undefined;
    const suffix = descriptionSuffix(reopen);
    const desc = rel === undefined ? suffix.trimStart() : `${rel}${suffix}`;
    return sessionRowOf({
      source: "live",
      agentName: agent.name,
      cwd,
      sessionId: info.sessionId,
      label: baseLabel,
      open,
      description: desc,
      tooltip:
        `${agent.displayName}\n${info.sessionId}\n${cwd}\n` +
        (rel !== undefined ? `Last active ${rel}\n` : "") +
        `${HISTORY_SOURCE_LIVE}\n${HISTORY_HELP}` +
        reopenLimitation(reopen),
      reopen,
    });
  });
}

/** Local-store rows for one agent/cwd: cwd-filtered, newest first (stable
 * insertion order on equal lastActiveAt), capability-honest suffixes. */
function localRows(
  agent: SessionTreeAgent,
  cwd: string,
  entries: HistoryEntry[],
  caps: SessionCapabilityRecord | undefined,
  openSessions: OpenSessionRef[],
  now: number,
  view: SessionTreeView,
): SessionRow[] {
  const reopen = reopenOf(caps);
  return entries
    .filter((e) => e.agentName === agent.name && e.cwd === cwd)
    .sort((a, b) => b.lastActiveAt - a.lastActiveAt)
    .map((entry): SessionRow => {
      const open = isOpen(openSessions, entry.agentName, entry.cwd, entry.sessionId);
      const rel = relativeTime(entry.lastActiveAt, now);
      // Suffixes assert capability facts — never on unknown-capability rows.
      const suffix = caps !== undefined ? descriptionSuffix(reopen) : "";
      const limitation = caps !== undefined ? reopenLimitation(reopen) : view.unknownReopenLimitation;
      return sessionRowOf({
        source: "local",
        agentName: entry.agentName,
        cwd: entry.cwd,
        sessionId: entry.sessionId,
        label: sessionLabel(entry),
        open,
        description: `${rel}${suffix}`,
        tooltip:
          `${agent.displayName}\n${entry.sessionId}\n${entry.cwd}\n` +
          `Last active ${rel}\n${HISTORY_SOURCE_LOCAL}\n${HISTORY_HELP}` +
          limitation,
        reopen,
      });
    });
}

/** Build the full tree: one tier-1 agent node per catalog agent, each
 * with its tier-2 rows. Pure — same state in, same rows out. */
export function buildSessionTree(state: SessionTreeState): AgentNode[] {
  const view = state.browser === true ? BROWSER_SESSION_TREE_VIEW : NATIVE_SESSION_TREE_VIEW;
  return state.agents.map((agent): AgentNode => {
    const caps = getOwnValue(state.capabilities, agent.name);
    const tooltip =
      `${agent.displayName}\n` +
      (state.historyCwd !== undefined
        ? `History folder: ${state.historyCwd}`
        : "History folder: none selected") +
      view.agentTooltipExtra;
    const shortHistoryCwd = state.historyCwd !== undefined ? shortCwd(state.historyCwd) : undefined;
    const description = view.agentDescription(agent.executable, shortHistoryCwd);
    const node: AgentNode = {
      type: "agent",
      id: `agent:${agent.name}`,
      agentName: agent.name,
      label: agent.displayName,
      description,
      tooltip,
      icon: getOwnValue(state.refreshing, agent.name) === true ? "$(sync~spin)" : "$(robot)",
      contextValue: "acpAgent",
      children: [],
    };
    if (state.historyCwd === undefined) {
      node.children.push(hintRow({
        id: `${node.id}:no-folder`,
        label: SESSION_TREE_COPY.chooseHistoryFolder,
        contextValue: "acpHint",
        icon: "$(info)",
        command: "schaltpult.chooseHistoryFolder",
        tooltip: undefined,
      }));
      return node;
    }
    const consented = getOwnValue(state.consented, agent.name) === true;
    // Capabilities are unknown until the agent has been spawned once, and the
    // agent cannot be spawned without consent — browser asks up front instead
    // of showing a dead "No history yet" row.
    const source = view.askConsentOnUnknown && !consented && caps === undefined
      ? "consent"
      : selectTier2Source(
        caps,
        consented,
        state.entries.some((e) => e.agentName === agent.name && e.cwd === state.historyCwd),
      );
    node.tier2Source = source;
    if (source === "consent") {
      if (view.consentKeepsLocalRows) {
        // Local metadata stays visible; exactly one trailing consent leaf.
        const saved = localRows(agent, state.historyCwd, state.entries, caps, state.openSessions, state.now, view);
        saved.push(hintRow({
          id: `${node.id}:consent`,
          label: SESSION_TREE_COPY.grantAccess,
          contextValue: "acpHint",
          icon: "$(shield)",
          command: "schaltpult.grantAgentAccess",
          tooltip: undefined,
        }, {
          ...view.hintExtras("consent"),
          args: [{ agentName: agent.name }],
          ...(saved.length === 0 && view.consentNoRowsDescription !== undefined
            ? { description: view.consentNoRowsDescription }
            : {}),
        }));
        node.children = saved;
        return node;
      }
      node.children.push(hintRow({
        id: `${node.id}:consent`,
        label: SESSION_TREE_COPY.grantAccess,
        contextValue: "acpHint",
        icon: "$(shield)",
        command: "schaltpult.grantAgentAccess",
        tooltip: undefined,
      }, { ...view.hintExtras("consent"), args: [{ agentName: agent.name }] }));
      return node;
    }
    if (source === "live") {
      const listing = getOwnValue(state.listings, agent.name);
      // Rows render only from the slot that OWNS the visible folder —
      // a stale-folder slot is treated as absent, never re-labeled.
      if (listing !== undefined && listing.cwd === state.historyCwd) {
        node.children = liveRows(
          agent, listing.cwd, listing.state, caps, state.openSessions, state.now,
          view, state.authMethods === undefined ? undefined : getOwnValue(state.authMethods, agent.name),
        );
        return node;
      }
      // No last-known listing yet: the background refresh renders on arrival.
      node.children.push(hintRow({
        id: `${node.id}:loading`,
        label: SESSION_TREE_COPY.loading,
        contextValue: "acpHint",
        icon: "$(loading~spin)",
        command: undefined,
        tooltip: undefined,
      }));
      return node;
    }
    if (source === "unavailable") {
      // A known no-capability agent still shows its saved local rows in the
      // browser view — visible and inert, never hidden.
      if (view.unavailableKeepsLocalRows) {
        const saved = localRows(agent, state.historyCwd, state.entries, caps, state.openSessions, state.now, view);
        if (saved.length > 0) {
          node.children = saved;
          return node;
        }
      }
      node.children.push(hintRow({
        id: `${node.id}:unavailable`,
        label: SESSION_TREE_COPY.historyUnavailable,
        contextValue: "acpHint",
        icon: "$(circle-slash)",
        command: undefined,
        tooltip: undefined,
      }, view.hintExtras("unavailable")));
      return node;
    }
    const rows = localRows(agent, state.historyCwd, state.entries, caps, state.openSessions, state.now, view);
    if (rows.length === 0) {
      node.children.push(
        hintRow({
          // Cold start: capabilities unknown (probing banned) and the
          // local store empty — a visible hint, never a hidden row.
          id: `${node.id}:cold`,
          label: SESSION_TREE_COPY.noHistoryYet,
          contextValue: "acpHint",
          icon: "$(info)",
          command: undefined,
          tooltip: undefined,
        }, view.hintExtras("cold")),
      );
      return node;
    }
    node.children = rows;
    return node;
  });
}
