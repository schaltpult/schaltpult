// Browser-safe overview wire contract: data types only —
// no runtime imports, no host infrastructure; the overview webview bundle
// may type-import this module without dragging vscode or node code. The
// snapshot carries card summaries, selection, counts, and confirmations
// ONLY — no transcript, process, or protocol objects.

/** Card primary states, §6.2. `state-unavailable` is the unreachable fallback. */
export type CardPrimaryState =
  | "stopping" | "crashed" | "error" | "signing-in" | "sign-in-required"
  | "session-creation-failed" | "session-unavailable" | "open-failed" | "restore-failed"
  | "connecting" | "opening-session" | "restoring-session" | "creating-session"
  | "cancelling" | "needs-input" | "working" | "ready" | "state-unavailable";

export type SummaryCounts = {
  open: number;
  working?: number;
  needsInput?: number;
  errors?: number;
  closing?: number;
  /** Additive subagents segment — set by the coordinator
   * from the tree join, NEVER by projectCounts (root-only input). */
  subagents?: number;
};

/** Hint union for card actions. permittedActions is a HINT the host
 * computes for rendering — never authority; the host revalidates every
 * targeted intent against membership/state/ownership when handling it. */
export type OverviewPermittedAction =
  | "rename" | "pin" | "mark-unread" | "cancel-turn" | "restart-request" | "stop-and-close" | "new-with-agent";

/** Kinds a root-owned pending request can carry on the wire — never payloads. */
export type PendingRequestKind = "permission" | "elicitation-form" | "elicitation-url";

/** Independent inactivity health detail — a browser-safe mirror of
 * the host watchdog's "possibly stalled" truth. Explains uncertainty only;
 * it never replaces the card's primary state and owns no timers. */
export type OverviewTurnHealth = {
  state: "possibly-stalled";
  thresholdSeconds: number;
  secondsSinceProgress: number;
  /** The user dismissed this stall episode. */
  dismissed: boolean;
  /** The captured turn identity the overview alert echoes back. */
  generation: number;
  turnToken: number;
};

/** Absent session state is explicit — provisional vs established,
 * never an empty-string session id or a sentinel chatId. */
type SessionIdentityView =
  | { state: "provisional" }
  | { state: "established"; sessionId: string };

/** Host-computed idle-group summary — COUNT ONLY. The
 * label is composed host-side exactly as `Inactive subagents (n)`; the renderer
 * consumes it verbatim and never formats or re-derives anything. No other
 * aggregates ride here (unread/error rollups live on the parent card). */
export type OverviewIdleGroupSummary = {
  /** Stable, derived from parent identity — never a raw session id. */
  groupId: string;
  /** Exactly `Inactive subagents (n)` — host-computed copy. */
  label: string;
  count: number;
};

/** One compact nested child row — plain
 * JSON-stable data only; every string (title, label, ancestors) is
 * host-computed before it crosses the webview boundary. */
export type ChildRowSummary = {
  childId: string;
  title: string;
  /** Work-state vocabulary label, e.g. "Running", "Idle · finished".
   * Absent on the idle-group row: its title is the group label and it has
   * no per-row work state. Also absent on inactive rows with no
   * confirmed idle outcome (historical/restored) — the renderer must render
   * no state slot in that case; a confirmed idle outcome keeps its
   * `Idle · <outcome>` label. */
  stateLabel?: string;
  workStateTag: string;
  /** True iff stateLabel is an idle error outcome. */
  errorTag: boolean;
  unread: boolean;
  needsInput: boolean;
  /** A question or permission request of it is open; `needsInput` can also be
   * the agent's word for its state alone. */
  asks?: true;
  cancelPermitted: boolean;
  /** 1 for a direct root child; host-supplied (renderer only indents). */
  depth: number;
  /** Breadcrumb ancestors between root and this child, outermost first. */
  ancestorTitles: readonly string[];
  /** Host-minted ancestor childIds mirroring ancestorTitles (collapse math). */
  ancestorIds: readonly string[];
  /** Host-owned expansion fact — hidden rows keep DOM identity.
   * On a grouped child row this fact carries the owning
   * group's expansion (inverted default — absent record = collapsed); the
   * renderer derives the group row's aria-expanded from exactly this. */
  hidden: boolean;
  /** Tooltip/aria-only identity — never widens the row. */
  description?: string;
  sessionId?: string;
  /** The owning group's host-minted id — present on the
   * group row AND on every grouped child row (the group reference). */
  idleGroupId?: string;
  /** Host-computed group summary — present on the GROUP
   * ROW ONLY (a row with idleGroupId but no idleGroup is a grouped child). */
  idleGroup?: OverviewIdleGroupSummary;
  /** The row belongs to a retired/historical generation —
   * rendered muted with no live controls (the host never pairs historical
   * with a cancel grant). Additive; absence = live row. */
  historical?: true;
};

/** One card summary: identity, display data, projected state, and
 * attention indicators only. */
export type CardSummary = {
  chatId: string;
  /** §5.2 precedence, incl. the `Conversation N` ordinal fallback. */
  title: string;
  agentDisplayName: string;
  agentKey: string;
  /** §5.2 disambiguated label plus the full path for tooltips/a11y. */
  directoryLabel: string;
  directoryFull: string;
  primary: CardPrimaryState;
  detail?: string;
  unread: boolean;
  draft: boolean;
  /** Epoch ms of the root's newest truthful activity — the
   * agent's session `updatedAt` or this host's own observed live activity.
   * Absent when neither exists; the renderer then draws no time at all. */
  lastActivityAt?: number;
  /** Host-computed queued-prompt count;
   * 0 = badge hidden. Never a webview-side map. */
  queued?: number;
  /** Scheduled rows still waiting for their time; absent = none. */
  scheduled?: number;
  /** Background tasks still running; absent = none. */
  background?: number;
  permittedActions: readonly OverviewPermittedAction[];
  /** The user keeps this chat at the top. */
  pinned?: true;
  /** Present only while the watchdog reports the turn possibly
   * stalled; absence is explicit health (never a sentinel value). */
  health?: OverviewTurnHealth;
  /** Session details are optional and, when present, explicit. */
  session?: SessionIdentityView;
  /** All descendants in announcement order (flat, indented
   * by depth); absent = no children (no disclosure is rendered then). */
  children?: readonly ChildRowSummary[];
  /** Descendant rollup copy — present exactly when
   * a descendant has pending input or unread activity; survives collapse. */
  descendantSummary?: string;
  /** Browser-only additive carrier; native snapshots omit it.
   * Kinds only — never request payload, prompt or URL text. */
  pendingRequests?: readonly PendingRequestKind[];
};

/** §10.4 card-local close confirmation: the affected chat plus whether a
 * draft would be lost (mentioned only when one exists). */
export type CardConfirmation = {
  chatId: string;
  hasDraft: boolean;
  /** Host-assigned identity of the stop question; absent = legacy content key. */
  question?: number;
  /** Background tasks still running; absent = none. */
  background?: number;
  /** Queued prompts still waiting; absent = none. */
  queued?: number;
  /** Send-now prompts about to send; absent = none. */
  queueNext?: number;
};

/** Explicit selection state — a conversation or none. */
export type OverviewSelection =
  | { t: "conversation"; chatId: string }
  | { t: "child"; chatId: string; childId: string }
  | { t: "none" };

/** Full summary-array snapshot; host-monotonic overviewRev is
 * separate from each conversation's timeline revision. */
export type OverviewSnapshot = {
  overviewRev: number;
  selection: OverviewSelection;
  /** Pinned ones first, each group in stable creation order. */
  cards: readonly CardSummary[];
  /** §6.4 counts; zero-valued optional categories are omitted. */
  counts: SummaryCounts;
  confirmations?: readonly CardConfirmation[];
  /** 47: additive browser copy carrier for the empty state;
   * absent = the shared renderer's native literal, byte-for-byte. */
  emptyBody?: string;
  /** Additive browser-surface fact; absent = the native mount, whose
   * row output is byte-for-byte unchanged. `"browser"` suppresses every
   * row-level cancel, since the browser authority refuses `overview/child-cancel`. */
  surface?: "browser";
};

/** §11.4 narrow intent allowlist — readiness, activate, find, start, next
 * input, rename, cancel turn, request/confirm/cancel close — plus the
 * §14.4 local-UI belt-2 signal (a UI-state fact, not an action). */
export type OverviewIntentCommand =
  | "overview/ready"
  | "overview/local-ui"
  | "overview/activate"
  | "overview/find"
  | "overview/start"
  | "overview/next-input"
  | "overview/rename"
  | "overview/pin"
  | "overview/mark-unread"
  | "overview/mark-all-read"
  | "overview/cancel-turn"
  | "overview/restart-request"
  | "overview/close-request"
  | "overview/close-confirm"
  | "overview/close-cancel"
  /** Child-targeted overview intents — membership-gated per child. */
  | "overview/select-child"
  | "overview/toggle-expand"
  /** Idle-group disclosure toggle — membership-gated like children. */
  | "overview/toggle-idle-group"
  | "overview/child-cancel";

/** Parsed overview intents; every targeted action carries chatId. */
export type OverviewIntent =
  | { command: "overview/ready" }
  | { command: "overview/local-ui"; open: boolean }
  | { command: "overview/activate"; chatId: string }
  | { command: "overview/find" }
  /** §10.1 card-menu variant names its card so the launcher prefills from
   * it — untargeted otherwise (no membership gate; a stale id just drops
   * the prefill host-side). */
  | { command: "overview/start"; chatId?: string }
  /** Untargeted global attention action — the coordinator
   * chooses the target, never the payload. An optional chatId is a stale
   * renderer-source hint from already-open documents, never authority. */
  | { command: "overview/next-input"; chatId?: string }
  | { command: "overview/rename"; chatId: string; title: string }
  | { command: "overview/pin"; chatId: string; pinned: boolean }
  | { command: "overview/mark-unread"; chatId: string }
  /** Every running chat and subagent of the project, for this client only. */
  | { command: "overview/mark-all-read" }
  | { command: "overview/cancel-turn"; chatId: string }
  /** Request the host-owned Restart confirmation for the NAMED chat
   * (the conversationRecovery lease — never a direct process action). */
  | { command: "overview/restart-request"; chatId: string }
  | { command: "overview/close-request"; chatId: string }
  | { command: "overview/close-confirm"; chatId: string }
  | { command: "overview/close-cancel"; chatId: string }
  /** Select a child session, toggle a host-owned branch, or cancel a child's
   * work through the EXISTING aggregate authorization chain. */
  | { command: "overview/select-child"; chatId: string; childId: string }
  | { command: "overview/toggle-expand"; chatId: string; childId: string }
  /** Expand/collapse the per-parent idle group row —
   * childId carries the host-minted group id (an `ig:` id, never a raw
   * session id); validated against announced rows like any child row. */
  | { command: "overview/toggle-idle-group"; chatId: string; childId: string }
  | { command: "overview/child-cancel"; chatId: string; childId: string };
