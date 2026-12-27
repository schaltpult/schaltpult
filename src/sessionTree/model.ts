// The pure, vscode-free Agents
// tree model. Identical state input produces identical rows (purity is pinned
// by test). Tier 1 = one row per catalog agent; tier 2 selects its source
// from the capability cache + consent: live session/list rows
// (exclusive), local-store rows, an honest state leaf, or the
// consent leaf. All strings verbatim from the UI spec.

import { LOADING_MORE_LABEL } from "../agentsView/contract.js";
import type { HistoryEntry } from "../chat/historyStore.js";
import type { SessionCapabilityRecord } from "../discovery/capabilityCache.js";
import { canReplay } from "../protocol/peer.js";
import type { LiveListingState, RemoteSessionInfo } from "../discovery/discoveryListing.js";
import type { ListingSlot } from "../host/historyDiscoveryCoordinator.js";
import { basename, relativeTime } from "../util/format.js";


/** Tree label cap — 60 UTF-16 code units, single U+2026 marker. */
export const TREE_LABEL_CAP = 60;

/** Human source labels + shared help, appended to row tooltips. */
const HISTORY_SOURCE_LIVE = "Source: Agent-listed history";
const HISTORY_SOURCE_LOCAL = "Source: Local history";
export const HISTORY_HELP = "Local history is stored by this editor; agent-listed history comes from the agent's session list.";

export type SessionTreeAgent = {
  name: string;
  displayName: string;
  /** Browser-only: the agent definition executable shown as the agent row description. */
  executable?: string;
  /** Browser-only: literal agent definition args (terminal-method tooltips only). */
  args?: readonly string[];
};
export type OpenSessionRef = { agentName: string; cwd: string; sessionId: string };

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
export type Tier2Source = "live" | "local" | "consent" | "unavailable" | "cold";

/** Browser agent-row source suffix: only these two sources name
 * themselves; consent, cold and unavailable keep the executable alone. */
/** Browser-additive hint bodies, declared once. */
const HINT_DESCRIPTIONS = {
  cold: "Saved sessions appear here after an agent conversation.",
  consent: "No local sessions for this folder yet.",
  unavailable: "This agent does not advertise session listing or reopening.",
  error: "Retry to load this agent's sessions.",
  pageError: "The sessions already shown are unchanged. Retry to continue.",
  auth: "Sign in to list this agent's history.",
} as const;

const PAGE_ERROR_LABEL = "Couldn't load more";
const METHOD_DESCRIPTION_FALLBACK = "Sign in with this method.";
const TERMINAL_METHOD_DESCRIPTION = "Terminal sign-in — run this method outside the browser.";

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

/** Truncate at `cap` UTF-16 code units with a single U+2026 — never ASCII dots. */
export function truncateLabel(text: string, cap: number = TREE_LABEL_CAP): string {
  return text.length <= cap ? text : `${text.slice(0, cap - 1)}…`;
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

function isOpen(openSessions: OpenSessionRef[], entry: HistoryEntry): boolean {
  return openSessions.some(
    (o) => o.agentName === entry.agentName && o.cwd === entry.cwd && o.sessionId === entry.sessionId,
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

/** Browser-only: an unknown capability record never claims Cannot reopen. */
const REOPEN_UNKNOWN_LIMITATION =
  "\nReopening needs this agent's capabilities, which are not known yet. Start a conversation with it once.";

function liveRows(
  agent: SessionTreeAgent,
  cwd: string,
  listing: LiveListingState,
  caps: SessionCapabilityRecord | undefined,
  openSessions: OpenSessionRef[],
  now: number,
  browser: boolean,
  authMethods: readonly SessionTreeAuthMethod[] | undefined,
): SessionRow[] {
  if (listing.status === "loading" && listing.rows.length === 0) {
    return [{
      type: "hint", id: `agent:${agent.name}:loading`, label: "Loading…",
      contextValue: "acpHint", icon: "$(loading~spin)", command: undefined, tooltip: undefined,
      ...(browser ? { hintKind: "loading" } : {}),
    }];
  }
  if (listing.status === "error") {
    // Browser-only: a page error after rows arrived keeps every accumulated
    // row and appends one trailing retry leaf. A first-page error keeps the
    // shipped single-leaf shape.
    if (browser && listing.rows.length > 0) {
      const kept = liveSessionRows(agent, cwd, listing.rows, caps, openSessions, now);
      kept.push({
        type: "hint", id: `agent:${agent.name}:error`, label: PAGE_ERROR_LABEL,
        contextValue: "acpHint", icon: "$(error)", command: "schaltpult.refreshSessions",
        args: [{ agentName: agent.name, cwd }], tooltip: undefined,
        hintKind: "pageError", description: HINT_DESCRIPTIONS.pageError,
      });
      return kept;
    }
    return [{
      type: "hint", id: `agent:${agent.name}:error`, label: "Couldn't load history",
      contextValue: "acpHint", icon: "$(error)", command: "schaltpult.refreshSessions",
      args: [{ agentName: agent.name, cwd }], tooltip: undefined,
      ...(browser ? { hintKind: "error", description: HINT_DESCRIPTIONS.error } : {}),
    }];
  }
  if (listing.status === "auth") {
    if (browser) {
      const intro: SessionRow = {
        type: "hint", id: `agent:${agent.name}:auth`, label: "Authentication required",
        contextValue: "acpHint", icon: "$(key)", command: undefined,
        tooltip: undefined, hintKind: "auth", description: HINT_DESCRIPTIONS.auth,
      };
      const methods = (authMethods ?? []).map((method): SessionRow => {
        if (method.type === "terminal") {
          // Literal executable + agent definition args + method args + cwd + env NAMES.
          const args = [...(agent.args ?? []), ...(method.args ?? [])].join(" ");
          const env = (method.envNames ?? []).join(", ");
          return {
            type: "hint",
            id: `agent:${agent.name}:auth-method:${method.id}`,
            label: method.name,
            contextValue: "acpHint",
            icon: "$(key)",
            command: undefined,
            tooltip:
              `${agent.executable ?? agent.name}\n${args}\n${cwd}\n${env}`,
            hintKind: "authMethod",
            description: TERMINAL_METHOD_DESCRIPTION,
          };
        }
        return {
          type: "hint",
          id: `agent:${agent.name}:auth-method:${method.id}`,
          label: method.name,
          contextValue: "acpHint",
          icon: "$(key)",
          command: "schaltpult.treeAuthenticate",
          args: [{ agentName: agent.name, cwd }],
          tooltip: undefined,
          hintKind: "authMethod",
          description: method.description !== undefined && method.description.length > 0
            ? method.description
            : METHOD_DESCRIPTION_FALLBACK,
          methodId: method.id,
        };
      });
      return [intro, ...methods];
    }
    return [{
      type: "hint", id: `agent:${agent.name}:auth`, label: "Authentication required",
      contextValue: "acpHint", icon: "$(key)", command: "schaltpult.treeAuthenticate",
      args: [{ agentName: agent.name, cwd }], tooltip: undefined,
    }];
  }
  const rows = liveSessionRows(agent, cwd, listing.rows, caps, openSessions, now);
  // The live-empty hint and the cursor-dependent pagination
  // leaf COEXIST — an empty accumulated listing with a next cursor keeps the
  // actionable Load more as the final child. When rows arrive only this
  // empty hint disappears (the exclusive live display is preserved).
  if (rows.length === 0) {
    rows.push({
      type: "hint", id: `agent:${agent.name}:live-empty`, label: "No sessions for this folder",
      contextValue: "acpHint", icon: "$(info)", command: undefined, tooltip: undefined,
      ...(browser ? { hintKind: "live-empty" } : {}),
    });
  }
  if (listing.nextCursor !== null) {
    rows.push({
      type: "hint",
      id: `agent:${agent.name}:load-more`,
      label: listing.loadingMore ? LOADING_MORE_LABEL : "Load more…",
      contextValue: "acpHint",
      icon: "$(chevron-down)",
      command: "schaltpult.loadMoreSessions",
      args: [{ agentName: agent.name, cwd }],
      tooltip: undefined,
      ...(browser ? { hintKind: "load-more" } : {}),
    });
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
    const label = info.title !== undefined && info.title.length > 0
      ? truncateLabel(info.title)
      : `Session ${info.sessionId.slice(0, 8)}`;
    const open = openSessions.some(
      (o) => o.agentName === agent.name && o.cwd === cwd && o.sessionId === info.sessionId,
    );
    const rel = info.lastActiveAt !== undefined ? relativeTime(info.lastActiveAt, now) : undefined;
    const desc = [rel, descriptionSuffix(reopen)].filter((p) => p !== undefined && p !== "").join("");
    return {
      type: "session",
      id: `session:${agent.name}:${cwd}:${info.sessionId}`,
      agentName: agent.name,
      cwd,
      sessionId: info.sessionId,
      label: open ? `${label} (open in Chat)` : label,
      description: desc,
      tooltip:
        `${agent.displayName}\n${info.sessionId}\n${cwd}\n` +
        (rel !== undefined ? `Last active ${rel}\n` : "") +
        `${HISTORY_SOURCE_LIVE}\n${HISTORY_HELP}` +
        reopenLimitation(reopen),
      icon: "$(comment-discussion)",
      contextValue: "acpSession.live",
      source: "live",
      reopen,
      openInChat: open,
    };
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
  browser: boolean,
): SessionRow[] {
  const reopen = reopenOf(caps);
  return entries
    .filter((e) => e.agentName === agent.name && e.cwd === cwd)
    .sort((a, b) => b.lastActiveAt - a.lastActiveAt)
    .map((entry): SessionRow => {
      const open = isOpen(openSessions, entry);
      const rel = relativeTime(entry.lastActiveAt, now);
      // Suffixes assert capability facts — never on unknown-capability rows.
      const suffix = caps !== undefined ? descriptionSuffix(reopen) : "";
      const limitation = caps !== undefined
        ? reopenLimitation(reopen)
        : browser
          ? REOPEN_UNKNOWN_LIMITATION
          : "";
      return {
        type: "session",
        id: `session:${agent.name}:${entry.cwd}:${entry.sessionId}`,
        agentName: entry.agentName,
        cwd: entry.cwd,
        sessionId: entry.sessionId,
        label: open ? `${sessionLabel(entry)} (open in Chat)` : sessionLabel(entry),
        description: `${rel}${suffix}`,
        tooltip:
          `${agent.displayName}\n${entry.sessionId}\n${entry.cwd}\n` +
          `Last active ${rel}\n${HISTORY_SOURCE_LOCAL}\n${HISTORY_HELP}` +
          limitation,
        icon: "$(comment-discussion)",
        contextValue: "acpSession.local",
        source: "local",
        reopen,
        openInChat: open,
      };
    });
}

/** Build the full tree: one tier-1 agent node per catalog agent, each
 * with its tier-2 rows. Pure — same state in, same rows out. */
export function buildSessionTree(state: SessionTreeState): AgentNode[] {
  const browser = state.browser === true;
  return state.agents.map((agent): AgentNode => {
    const caps = state.capabilities[agent.name];
    const tooltip =
      `${agent.displayName}\n` +
      (state.historyCwd !== undefined
        ? `History folder: ${state.historyCwd}`
        : "History folder: none selected") +
      (browser ? "" : `\nRight-click to change the history folder`);
    const description = browser
      ? agent.executable !== undefined
        ? agent.executable
        : state.historyCwd !== undefined
          ? shortCwd(state.historyCwd)
          : undefined
      : state.historyCwd !== undefined
        ? shortCwd(state.historyCwd)
        : undefined;
    const node: AgentNode = {
      type: "agent",
      id: `agent:${agent.name}`,
      agentName: agent.name,
      label: agent.displayName,
      description,
      tooltip,
      icon: state.refreshing[agent.name] === true ? "$(sync~spin)" : "$(robot)",
      contextValue: "acpAgent",
      children: [],
    };
    if (state.historyCwd === undefined) {
      node.children.push({
        type: "hint",
        id: `${node.id}:no-folder`,
        label: "Choose a history folder to list sessions",
        contextValue: "acpHint",
        icon: "$(info)",
        command: "schaltpult.chooseHistoryFolder",
        tooltip: undefined,
      });
      return node;
    }
    const consented = state.consented[agent.name] === true;
    // Browser: capabilities are unknown until the agent has been spawned once,
    // and the agent cannot be spawned without consent — so ask up front
    // instead of showing a dead "No history yet" row.
    const source = browser && !consented && caps === undefined
      ? "consent"
      : selectTier2Source(
        caps,
        consented,
        state.entries.some((e) => e.agentName === agent.name && e.cwd === state.historyCwd),
      );
    node.tier2Source = source;
    if (source === "consent") {
      if (browser) {
        // Local metadata stays visible; exactly one trailing consent leaf.
        const saved = localRows(agent, state.historyCwd, state.entries, caps, state.openSessions, state.now, browser);
        saved.push({
          type: "hint", id: `${node.id}:consent`, label: "Grant access…",
          contextValue: "acpHint", icon: "$(shield)", command: "schaltpult.grantAgentAccess",
          args: [{ agentName: agent.name }], tooltip: undefined,
          hintKind: "consent",
          ...(saved.length === 0 ? { description: HINT_DESCRIPTIONS.consent } : {}),
        });
        node.children = saved;
        return node;
      }
      node.children.push({
        type: "hint", id: `${node.id}:consent`, label: "Grant access…",
        contextValue: "acpHint", icon: "$(shield)", command: "schaltpult.grantAgentAccess",
        args: [{ agentName: agent.name }], tooltip: undefined,
      });
      return node;
    }
    if (source === "live") {
      const listing = state.listings[agent.name];
      // Rows render only from the slot that OWNS the visible folder —
      // a stale-folder slot is treated as absent, never re-labeled.
      if (listing !== undefined && listing.cwd === state.historyCwd) {
        node.children = liveRows(
          agent, listing.cwd, listing.state, caps, state.openSessions, state.now,
          browser, state.authMethods?.[agent.name],
        );
        return node;
      }
      // No last-known listing yet: the background refresh renders on arrival.
      node.children.push({
        type: "hint", id: `${node.id}:loading`, label: "Loading…",
        contextValue: "acpHint", icon: "$(loading~spin)", command: undefined, tooltip: undefined,
      });
      return node;
    }
    if (source === "unavailable") {
      // Browser-only: a known no-capability agent still shows its
      // saved local rows — visible and inert, never hidden.
      if (browser) {
        const saved = localRows(agent, state.historyCwd, state.entries, caps, state.openSessions, state.now, browser);
        if (saved.length > 0) {
          node.children = saved;
          return node;
        }
      }
      node.children.push({
        type: "hint", id: `${node.id}:unavailable`, label: "History unavailable",
        contextValue: "acpHint", icon: "$(circle-slash)", command: undefined, tooltip: undefined,
        ...(browser ? { hintKind: "unavailable", description: HINT_DESCRIPTIONS.unavailable } : {}),
      });
      return node;
    }
    const rows = localRows(agent, state.historyCwd, state.entries, caps, state.openSessions, state.now, browser);
    if (rows.length === 0) {
      node.children.push(
        {
          // Cold start: capabilities unknown (probing banned) and the
          // local store empty — a visible hint, never a hidden row.
          type: "hint",
          id: `${node.id}:cold`,
          label: "No history yet",
          contextValue: "acpHint",
          icon: "$(info)",
          command: undefined,
          tooltip: undefined,
          ...(browser ? { hintKind: "cold", description: HINT_DESCRIPTIONS.cold } : {}),
        },
      );
      return node;
    }
    node.children = rows;
    return node;
  });
}
