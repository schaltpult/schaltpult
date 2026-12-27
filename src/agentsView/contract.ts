// Browser-safe Agents-view wire contract: data types only —
// no runtime imports, no host infrastructure; the agents webview bundle may
// type-import this module without dragging vscode or node code. The snapshot
// carries flat display rows ONLY — labels/descriptions/tooltips/suffixes are
// opaque strings projected by the host (the renderer never recomputes
// display state); no process, transport, or protocol objects cross the
// boundary.

/** Flat row kind. "load-more" is the pagination leaf (a hint subtype with its
 * own stable id shape `agent:NAME:load-more`). */
export type AgentsRowType = "agent" | "session" | "hint" | "load-more";

/** Hint-row routing discriminator: the existing seam command id the old tree
 * wired onto hint TreeItems (e.g. "schaltpult.chooseHistoryFolder"). A HINT for
 * rendering/routing only — the host revalidates every intent. */
export type AgentsCommandHint =
  | "schaltpult.chooseHistoryFolder"
  | "schaltpult.refreshSessions"
  | "schaltpult.treeAuthenticate"
  | "schaltpult.grantAgentAccess"
  | "schaltpult.loadMoreSessions";

/** The label of the load-more row while its page is on the way. */
export const LOADING_MORE_LABEL = "Loading more…";

/** One flat row. Fields are display-opaque; id is the stable model id
 * (`agent:NAME`, `session:NAME:cwd:id`, hint ids like `agent:NAME:load-more`). */
export type AgentsRowConfirm = {
  kind: "consent" | "forget" | "delete";
  prompt: string;
  facts: readonly { label: string; value: string; mono?: boolean }[];
  notes: readonly string[];
  confirmLabel: string;
  cancelLabel: string;
  /** Exact-agent definition revision the confirmation was built for. */
  revision?: string;
};

/** Two questions, asked one after the other: it cannot be undone. */
export type AgentsRowDeletion = readonly [first: AgentsRowConfirm, second: AgentsRowConfirm];

export type AgentsRowView = {
  id: string;
  type: AgentsRowType;
  level: 1 | 2;
  label: string;
  description?: string;
  tooltip?: string;
  /** Browser-only additive (UI round 2): the agent definition's scope
   * ("Global", "This project"). Native snapshots omit it, so their
   * row DOM is unchanged. */
  scopeLabel?: string;
  /** Agent-row expansion state (host-owned). */
  expanded?: boolean;
  /** Agent-row background-refresh spinner (model `$(sync~spin)`). */
  spinner?: boolean;
  /** Tier-2 session source; hints carry none. */
  source?: "live" | "local";
  commandHint?: AgentsCommandHint;
  /** Hint-leaf glyph override:
   * the Loading… leaf carries the rotating spinner; the retry leaf the
   * circle-slash. Absent → the commandHint's default glyph. */
  hintGlyph?: "spinner" | "slash";
  /** Intent payload identities — present only on rows whose actions need them. */
  agentName?: string;
  cwd?: string;
  sessionId?: string;
  /** Host-computed. false ⇒ visible but inert: no activation, aria-disabled. */
  openable?: boolean;
  /** Host-computed. false ⇒ no listing can start live here, so the renderer
   * hides Refresh; absent keeps the full action surface. */
  refreshable?: boolean;
  /** Host-computed transient row feedback (copy/forget/load-more/consent outcome). */
  status?: { tone: "info" | "error"; text: string };
  /** Host-computed two-step inline confirmation data. */
  confirm?: AgentsRowConfirm;
  /** Present only when the agent can delete this session now. */
  deletion?: AgentsRowDeletion;
  /** Agent-type discovery auth method id (hint rows only). */
  methodId?: string;
};

/** Host annotation keyed by row id, merged over the projected row last. */
export type AgentsRowAnnotation = Partial<
  Pick<AgentsRowView, "openable" | "refreshable" | "status" | "confirm" | "description" | "tooltip" | "scopeLabel">
>;

/** Host-computed action capability. The renderer hides an affordance
 * whose action is not permitted; it never infers authority from row shape. */
export type AgentsPermittedAction =
  | "toggle-expand"
  | "refresh"
  | "choose-folder"
  | "edit"
  | "remove"
  | "copy-session-id"
  | "forget-session"
  | "delete-session"
  | "load-more"
  | "open-session"
  | "consent"
  | "authenticate"
  | "retry"
  | "add";

/** Full-array snapshot; host-monotonic rev. */
export type AgentsSnapshot = {
  rev: number;
  rows: readonly AgentsRowView[];
  focusedRowId: string | null;
  /** Browser host hint. Omitted (native) = the full existing surface. */
  permittedActions?: readonly AgentsPermittedAction[];
};

/** Narrow intent allowlist: exactly one intent per existing
 * seam — no generic hint-command intent; per-command hint intents instead. */
export type AgentsIntentCommand =
  | "agents/ready"
  | "agents/toggle-expand"
  | "agents/refresh"
  | "agents/choose-folder"
  | "agents/edit"
  | "agents/remove"
  | "agents/copy-session-id"
  | "agents/forget-session"
  | "agents/delete-session"
  | "agents/load-more"
  | "agents/open-session"
  | "agents/consent"
  | "agents/authenticate"
  | "agents/retry"
  | "agents/choose-folder-hint"
  | "agents/copy-result"
  | "agents/add";

/** Parsed agents intents; every targeted action names its row identity. */
export type AgentsIntent =
  | { command: "agents/ready" }
  | { command: "agents/toggle-expand"; agentName: string }
  | { command: "agents/refresh"; agentName: string }
  | { command: "agents/choose-folder" }
  | { command: "agents/edit"; agentName: string }
  | { command: "agents/remove"; agentName: string }
  | { command: "agents/copy-session-id"; sessionId: string; agentName?: string; cwd?: string }
  | { command: "agents/forget-session"; sessionId: string; agentName?: string; cwd?: string }
  /** Sent after both questions were answered. */
  | { command: "agents/delete-session"; agentName: string; cwd: string; sessionId: string }
  | { command: "agents/load-more"; agentName: string }
  | { command: "agents/open-session"; agentName: string; cwd: string; sessionId: string }
  | { command: "agents/consent"; agentName: string; revision?: string }
  | { command: "agents/authenticate"; agentName: string; methodId?: string }
  | { command: "agents/retry"; agentName: string }
  | { command: "agents/choose-folder-hint"; agentName: string }
  | { command: "agents/add" }
  | {
      command: "agents/copy-result";
      agentName: string;
      cwd: string;
      sessionId: string;
      outcome: "copied" | "copy-failed";
    };

/** Offered in `session/status`: a connection may show the Agents pane of a
 * project without presenting that project (`agents/browse`). */
export const AGENTS_BROWSE_FEATURE = "agents-browse";

export type AgentsBrowseFrame =
  /** From here on the `agents` frames are those of the project. */
  | { t: "agents/browsing"; projectId: string }
  | { t: "agents/browse-refused"; reason: string }
  /** A chosen session is a chat of the project now, perhaps still loading. */
  | { t: "agents/opened"; projectId: string; chatId: string };
