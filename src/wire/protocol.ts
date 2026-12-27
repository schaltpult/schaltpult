// Browser-safe wire protocol: the host→webview DTO unions.
// Data types only — no runtime imports, no host infrastructure; the webview
// bundle may type-import this module without dragging vscode or node code.

import type { ProjectFeedFrame } from "../agentOverview/projectFeed.js";
import type { AutoApprovalSource } from "../subagents/interactions.js";
import type { AgentsBrowseFrame, AgentsSnapshot } from "../agentsView/contract.js";
import type { OverviewSnapshot } from "../agentOverview/contract.js";
import type { FilesEntryView, FilesRefusal } from "../files/contract.js";
import type { MessageCode, UserMessage } from "../messages/model.js";
import type { PartialFormValues } from "../application/partialForms.js";

/** Stable, text-free capture refusal codes. Mirrors the
 * plan-01 outcome vocabulary; a reason is a code, never a message or path. */
/** Explicit submission mode; queue is the default. */
export type SubmissionMode = "queue" | "send-now";

/** The wire-safe queued-prompt row (full text never crosses). `state` marks
 * a handoff row (`delivering`/`sent`), a send-now row (`next`) or a row with a
 * time of its own (`scheduled`); absent for every queued FIFO row. */
export type QueuedPromptView = {
  id: string;
  preview: string;
  /** True when `preview` is a prefix of the host-only full text. */
  truncated: boolean;
  attachments: number;
  state?: "delivering" | "sent" | "next" | "scheduled";
  /** The delivering row may be cancelled while the agent still holds it. */
  cancelable?: true;
  /** The message had this many attachments before a restart; only the text came back. */
  missingAttachments?: number;
  /** `scheduled` only: the instant (epoch ms) at which the host sends it. */
  sendAt?: number;
  /** `scheduled` only: why the host does not send it by itself any more. */
  held?: ScheduledHold;
};

/** `late`: the time passed while the host could not send. `restart`: it came back after one. */
export type ScheduledHold = "late" | "restart";

/** The agent stopped at a usage limit, and the host offers to go on later. */
export type UsageLimitView = {
  /** Its name, when the agent said which limit it is. */
  name?: string;
  /** When the limit resets (epoch ms); absent when the agent did not say. */
  resetsAt?: number;
  /** When the host would send the message; absent: the user has to choose. */
  continueAt?: number;
};

/** The chat goes on after a usage limit without being asked: when the limit
 * resets within a day, or after any one. */
export type AutoContinue = "short" | "any";

/** Host-owned cause of the last membership change. */
export type QueuedPromptDelta =
  | "enqueued"
  | "delivered"
  | "removed"
  | "next-removed"
  | "cleared"
  | "discarded"
  | "failed"
  | "uncertain"
  | "paused"
  | "resumed"
  | "scheduled"
  | "schedule-changed"
  | "schedule-late"
  | "schedule-removed";

export type CapturedBodyReason =
  | "missing"
  | "truncated"
  | "unavailable"
  | "stale"
  | "child-scope-unavailable";

/** The answer carries the opaque handle and display facts only; no body text
 * crosses here. */
export type CapturedBodyAnswerFrame = {
  t: "captured/answer";
  projectId: string;
  chatId: string;
  /** Present iff the answer belongs to the displayed child. */
  childId?: string;
  toolCallId: string;
  token: string;
  field: "input" | "output";
};

/** Refusal names the requested field with bounded ids and a code only. */
export type CapturedBodyRefusalFrame = {
  t: "captured/refused";
  projectId: string;
  chatId: string;
  childId?: string;
  toolCallId: string;
  field: "input" | "output";
  reason: CapturedBodyReason;
};

/** Host-confirmed copy outcome; never optimistic, never client text. */
export type CapturedBodyCopyOutcomeFrame = {
  t: "captured/copy-outcome";
  chatId: string;
  childId?: string;
  toolCallId: string;
  field: "input" | "output";
  outcome: "copied" | "missing" | "no-adapter" | "failed";
};

/** The host-retained raw body released to the owning page so
 * its clipboard bridge can perform the write. The page answers with
 * `captured/copy-result` and never sends text back. */
export type CapturedCopyTextFrame = {
  t: "captured/copy-text";
  token: string;
  chatId: string;
  childId?: string;
  toolCallId: string;
  field: "input" | "output";
  text: string;
};

/** One failed server-side delete: the path and the reason. */
export type AppResetFailure = { path: string; reason: string };

export type CatalogSnapshot = { name: string; displayName: string }[];

/** Footer payload (mirror of the reducer's UsageInfo). */
export type UsageView = { used?: number; size?: number; cost?: { amount: number; currency: string } };

/** 7F: one transcript row on the wire. Only the identity fields are shared;
 * `object` keeps host TimelineItems assignable, and the browser reads every
 * other field as opaque view data. A child-scope tool row additionally carries
 * the host-attached optional `receiptCwd` (bounded directory in effect when
 * the call arrived); root rows and older hosts omit it. */
export type ChatItemView = object & { type?: string; id?: string; receiptCwd?: string };

/** One effective agent definition + method env overlay. Only these
 * overlays cross the wire — never the shell environment, PATH or credentials
 * outside them. Values are displayed/copied as inert literals. */
export type AuthManualEnvView = { name: string; value: string; source: "agentDefinition" | "method" };

/** One terminal-type method as truthful manual guidance. The
 * executable/args/cwd/env/copyText block is omitted together when the host
 * cannot compose it; `copyText` is the exact host-composed block. */
export type AuthManualMethodView = {
  id: string;
  name: string;
  description?: string;
  /** The active launch agent definition's command, verbatim. */
  executable?: string;
  /** agent definition args followed by the method args, each element literal. */
  args?: string[];
  /** The chat's absolute working directory. */
  cwd?: string;
  env?: AuthManualEnvView[];
  /** Deterministic POSIX-single-quoted block; byte-identical to the display. */
  copyText?: string;
};

/** Inline auth card. `methods` carries agent-type
 * methods only (the one executable path); terminal methods appear only as
 * manual guidance. All fields beyond the pre-phase shape are optional —
 * `terminal-waiting` stays tolerated for the native renderer. */
export type AuthCardMessage = {
  t: "auth";
  chatId: string;
  state:
    | "waiting-pick"
    | "agent-running"
    | "terminal-waiting"
    | "manual-waiting"
    | "setup-failed"
    | "auth-failed"
    | "dismissed"
    | "none";
  methods: { id: string; name: string; type: string; description?: string }[];
  manualMethods?: AuthManualMethodView[];
  /** Live retention fact, recomputed on every projection — never cached. */
  retainedEstablishment?: boolean;
  failure?: "method-failed" | "establishment-failed";
};

/** One limit of the account, as far as the agent reported it. */
export type QuotaMeterView = {
  label: string;
  /** Used, in percent; can be above 100. */
  percent?: number;
  /** `12.40 USD of 50.00 USD`. */
  amount?: string;
  /** Epoch ms. */
  resetsAt?: number;
  level?: "warning" | "exceeded";
};
export type QuotaPoolView = { label: string; note?: string; meters: QuotaMeterView[] };
/** The usage limits of the agent's account, in its order. */
export type QuotaView = { pools: QuotaPoolView[] };

/** The agent's account, for display only. `text` is the host-composed state sentence. */
export type AuthAccountView = {
  text: string;
  accounts: { label: string; detail: string }[];
  signIn: boolean;
  signOut: boolean;
};

/** One ancestor link in the child view's breadcrumb nav. */
export type BreadcrumbCrumb = { label: string; chatId: string; childId?: string };

/** The browser-only reason a child view
 * is not showing live content. `none` is the explicit clear state — the
 * renderer hides the banner. Every sentence is composed by the host
 * (`src/host/childRecoveryCopy.ts`); the renderer never composes one. */
export type ChildRecoveryKind =
  | "staging"
  | "failed"
  | "request-only"
  | "retired"
  | "unreachable"
  | "unavailable"
  | "none";

/** The banner's whole payload: the kind and the host-composed sentence. */
export type ChildRecoveryView = { kind: ChildRecoveryKind; text: string };

/** The child strip's view facts — ONE explicit field set
 * shared by the activation `show-child` payload and the live `child-facts`
 * patch, so the two cannot drift. No index signature; `unavailable` is a
 * structural state (it replaces the timeline region), deliberately not a fact. */
export type ChildFactsView = {
  /** Host-computed "Subagent · {title}" (designation ellipsizes on title). */
  designation: string;
  /** Host-computed ancestor links; the renderer posts local select intents only. */
  breadcrumb: readonly BreadcrumbCrumb[];
  /** Additive browser fact — the last crumb is the
   * displayed location and carries `aria-current`. Absent on the native mount,
   * whose breadcrumb gains no attribute. */
  currentCrumb?: true;
  /** Pinned one-line notice — not a tooltip, not dismissible. */
  pinnedNotice: string;
  cancelPermitted: boolean;
  cancelPending: boolean;
  /** Browser-only host copy for the inline cancel
   * confirmation. Additive and optional — the native facts builder never sets
   * it, so the VSIX strip keeps its shipped single-activation control. */
  cancelConfirmation?: { prompt: string; confirm: string; keep: string };
  historical: boolean;
  /** The child's OWN independent usage record — null
   * = never reported (stays unknown; never root-inferred). Display
   * only: never summed with or subtracted from the root's usage. */
  usage: UsageView | null;
  /** True when the record belongs to a retired/historical generation. */
  usageHistorical: boolean;
  /** Host-precomputed cost line — posted ONLY when the
   * child's usage record reported (never for `{reported:false}`, which
   * omits the line entirely): either the costString-formatted value or
   * the host-built "Cost: unknown" label when the report carried no
   * cost. The renderer assigns it verbatim (textContent only); it never
   * formats, sums, or infers — missing is never rendered as 0.00. */
  costLine?: string;
  /** The child's effective directories (read-only context). */
  dirs: { cwd?: string; additionalDirectories?: string[] };
  /** Host-built view-level historical banner — exact
   * CONTEXT copy plus, when supplied, agent gap lines. Absent = no
   * banner; the renderer never composes or formats it. */
  historicalBanner?: string;
  /** Agent-provided gap lines — host-built strings the
   * renderer carries verbatim, one line each. Absent = none. */
  gapLines?: string[];
  /** A load/resume restore is in flight for this
   * child's owning root — staged content may still roll back. */
  staging?: true;
};

/** The Chat header's shared title/state projection — the
 * SAME card projection the overview renders (host-computed in panel.ts from
 * the coordinator's snapshot; the renderer never derives it). */
export type ChatHeaderView = {
  title: string;
  agent: string;
  directoryLabel: string;
  directory: string;
  stateWord: string;
  /** v2: host-built "N background tasks" text; absent = no indicator. */
  backgroundText?: string;
  /** The listed work behind `backgroundText`; travels with it. */
  backgroundItems?: readonly BackgroundItemView[];
  /** The whole chat can be forked now; absent = the agent does not support it. */
  forkOffered?: boolean;
  /** The agent's account; null = nothing to show now, absent = never reported. */
  account?: AuthAccountView | null;
  /** The usage limits of that account; null and absent as above. */
  quota?: QuotaView | null;
};

/** One entry of the agent's background-work list (v2), joined with what the
 * chat knows about it. Host-computed strings; ids only for navigation. */
export type BackgroundItemView = {
  /** Stable identity of the listed work. */
  key: string;
  kind: "terminal" | "tool" | "subagent" | "other";
  label: string;
  status: string;
  /** The terminal's working directory. */
  detail?: string;
  /** The terminal block inside that row. */
  terminalId?: string;
  /** The timeline row that shows it; also the target of Stop. */
  rowId?: string;
  /** The subagent's conversation. */
  childId?: string;
  /** The agent offers to cancel exactly this item. */
  canStop?: true;
};

/** One receipt's presence-only wire shape — identity, the
 * settled outcome and (for a definite failure) host-fixed reason copy. */
export type ReceiptFrameView = {
  actionId: string;
  chatId: string;
  outcome: "accepted" | "sent" | "failed" | "uncertain";
  reason?: string;
};

/** One rejected-work slot row, numbered per chat. */
export type RejectedRowView = { chatId: string; actionId: string; sequence: number; count: number };

/** One chat-owned failed-work row. Wire-safe: the
 * minted item id, never the action owner identity; full text stays on the
 * chat's presented tail because recovery needs the complete payload. */
export type FailedWorkRowView = {
  itemId: string;
  sequence: number;
  text: string;
  attachments: readonly { id: string; name: string; kind: string; size?: number }[];
  outcome: "failed" | "uncertain";
  reason?: string;
  /** Present (true only) when some attachment has no held handle under
   * the item's failed owner. The row keeps its bytes until an explicit
   * Discard; this flag only drives the unavailable sentence. */
  bytesUnavailable?: true;
};

/** Host→view frames plus the shell-local frames the browser delivers to a
 * mounted chat itself. The chat mount tolerates every variant it does not own. */
export type MessageSetFrame = { t: "message/set"; message: UserMessage };
export type MessageClearFrame = { t: "message/clear"; key: string };
export type MessagesSnapshotFrame = { t: "messages"; list: UserMessage[] };

/** Host-resolved starting modes for transcript scopes that hold no state of their
 * own: the user's last cycle, else the display setting, else `auto`. An absent or
 * malformed field resolves to `auto` in the renderer. */
export type DisplayDefaultsView = { reasoningMode?: string; toolMode?: string };

/** One message the user sent before; `saving` off means there are none. */
export type EarlierPrompt = { text: string; at: number; title?: string };

/** A prompt the user keeps under a name. */
export type NamedPrompt = { name: string; text: string };
/** The whole list, and why the last request did not work. */
export type SavedPromptsAnswer = { prompts: readonly NamedPrompt[]; problem?: string };

/** An "always allow" rule in words: every part it compares, one per line. */
export type PermissionRuleText = { title: string; lines: string[] };
/** A rule a card can offer; `optionId` is the "allow once" answer it goes with. */
export type PermissionRuleOffer = PermissionRuleText & { optionId: string };
export type PermissionRuleView = PermissionRuleText & { id: string };
/** The rules of one project, and why the last request did not work. */
export type PermissionRulesAnswer = { rules: readonly PermissionRuleView[]; problem?: string };

export type HostMessage =
  /** Browser-safe shared-component snapshots. Type-only variants —
   * the chat mount's update switch tolerates messages it does not own. */
  | { t: "overview"; snapshot: OverviewSnapshot }
  | { t: "agents"; snapshot: AgentsSnapshot }
  | AgentsBrowseFrame
  | ProjectFeedFrame
  | {
      t: "view";
      view: "welcome";
      catalog: CatalogSnapshot;
      /** Host-computed most-recently-used agent name for the
       * current workspace cwd — the launcher's default selection (display
       * convenience only). */
      recentAgent?: string | null;
      /** Unified launcher prefill — the current (or named)
       * conversation's agent + working directory, plus the conversation to
       * return to on cancel. Absent = the plain welcome flow. */
      prefill?: {
        agentName: string | null;
        cwdDir: string | null;
        returnChatId: string | null;
      };
    }
  | {
      /** Add-agent form view. Errors keep the entered values. */
      t: "view";
      view: "add-form";
      /** Scalar prefill (edit flow) — args ride prefillArgs. */
      prefill?: { name: string; displayName: string; command: string; protocol?: "v1" | "v2" | "auto" };
      /** The exact ordered argv riding the prefill — the literal-array
       * editor's data; no guessed serialization. */
      prefillArgs?: string[];
      /** Edit mode: the settings key this form updates. Absent = the plain
       * add flow. Copy-only — the host still validates every submit. */
      editing?: string;
      /** Entered literal-array values kept on error re-push. */
      literalValues?: AgentLiteralFormValues;
      errors?: Partial<Record<"name" | "displayName" | "command" | "args", string>>;
      /** Name collision — inline "overrides existing agent definition" confirm. */
      overrideConfirm?: { name: string };
    }
  | {
      t: "view";
      view: "consent";
      chatId: string;
      agentName: string;
      displayName: string;
      command: string;
      /** Exact literal agent definition argv shown by the consent card. The
       * consent identity also covers the definition's env keys and a digest of
       * its env values (never displayed). Copied host-side; the renderer only
       * displays it (textContent, verbatim, never re-parsed). */
      args: string[];
      /** Sorted env key names of the definition being consented to; values
       * never leave the host. Empty when the definition has no env. */
      envKeys: string[];
      /** Standalone: the canonical project directory the launch will
       * use. Optional — the native VSIX consent card keeps its current DTO. */
      cwd?: string | null;
      localCodeWarning: string;
      npxNote: string | null;
    }
  | {
      t: "view";
      view: "show-chat";
      chatId: string;
      cwd: string;
      /** Present only on the presentation of the chat which this tab's own
       * start created; opaque correlation, never authority. */
      startId?: string;
      /** Draft-restore slot (null = none). */
      draft?: string | null;
      /** Item-id scroll anchor reported by the renderer on switch-away. */
      anchorItemId?: string | null;
      /** The chat was pinned at the bottom when last left. */
      pinned?: boolean;
      /** The browser draws this connection's unread marker. */
      showUnseenMarker?: boolean;
      /** Usage-footer slot (later plan wires the value; null = none). */
      usage?: UsageView | null;
      /** Host-computed banner line 1 (customTitle ?? sessionTitle ?? agent display name). */
      bannerTitle?: string | null;
      /** The chat-scoped auto-approve toggle state (never persisted). */
      autoApprove?: boolean;
      /** Available slash commands (null = none advertised). */
      availableCommands?: SlashCommandView[] | null;
      /** Canonical session options view (null = nothing captured). */
      sessionOptions?: SessionOptionsView | null;
      /** Agent-scoped favorites, keyed configId → favorite model values. */
      modelFavorites?: Record<string, readonly string[]>;
      /** A session load is in progress for this chat — the
       * overlay rides the snapshot envelope so a reload reconstructs it. */
      loadInProgress?: boolean;
      /** Host-computed overlay sub-line label ({label} · {cwd basename}). */
      loadLabel?: string | null;
      /** Host-mirrored composer height — rides every replay
       * tail (focus/webview-ready/visibility); undefined = default 120. */
      composerHeight?: number;
      /** The two-line header's shared projection fields. */
      header?: ChatHeaderView | null;
      displayDefaults?: DisplayDefaultsView;
    }
  | ({
      /** The restricted child Chat view. chatId is the
       * OWNING ROOT connection; childId names the displayed child transcript.
       * draft is explicitly null and the composer fields are physically
       * omitted — the child view has no composer, attachments, queue,
       * options or status bar (no ghost chrome). The fact fields are the
       * SAME set the live `child-facts` patch carries. */
      t: "view";
      view: "show-child";
      chatId: string;
      childId: string;
      cwd: string;
      draft: null;
      /** The selected child is unrestorable with NO
       * retained content — the dedicated unavailable empty state replaces
       * the timeline (breadcrumb nav stays; never a close to the root). */
      unavailable?: true;
      /** A refresh restored this child from the tab's host
       * surface; the mount must not move focus again. Absent = activation. */
      restored?: true;
      displayDefaults?: DisplayDefaultsView;
    } & ChildFactsView)
  /** A live child strip patch — the activation view's fact
   * set, posted only when a value actually changed. Never timeline items,
   * never `unavailable`, never composer/draft fields. */
  | ({ t: "child-facts"; chatId: string; childId: string } & ChildFactsView)
  /** The browser-only child-recovery banner. Additive and
   * optional: a native snapshot never carries it and renders unchanged. The
   * whole sentence is host-composed; `kind: "none"` clears and hides it. */
  | ({ t: "child-recovery"; chatId: string; childId: string } & ChildRecoveryView)
  /** `childId` marks a child transcript's own snapshot
   * (the rev space is the child reducer's); root snapshots stay unchanged.
   * An in-place resume install carries the saved viewport so the
   * mounted renderer positions without a `view show-chat`; native snapshots
   * omit both fields. */
  | {
      t: "snapshot";
      chatId: string;
      childId?: string;
      rev: number;
      items: ChatItemView[];
      firstUnseenItemId?: string | null;
      anchorItemId?: string;
      pinned?: boolean;
    }
  /** Host→webview only, posted once after a genuine
   * hidden→visible replay — the renderer scrolls the scoped transcript end. */
  | { t: "reveal"; chatId: string; childId?: string }
  /** Live usage/title/options/commands/autoApprove
   * refresh for the focused chat (reload-safe: the same values ride the
   * show-chat tail, so no new session/update is needed). */
  | {
      t: "session-meta";
      chatId: string;
      bannerTitle: string;
      usage: UsageView | null;
      availableCommands?: SlashCommandView[] | null;
      sessionOptions?: SessionOptionsView | null;
      autoApprove?: boolean;
      /** Header refresh — patched in place, never a re-shell. */
      header?: ChatHeaderView | null;
      /** Global, like the defaults themselves: adopted for every open scope. */
      displayDefaults?: DisplayDefaultsView;
    }
  /** The starting display modes moved (a cycle, another tab, a setting edit).
   * Global and carries nothing else, so a replay can never overwrite per-chat
   * state; the mount re-seeds every scope nobody cycled. */
  | { t: "display-defaults"; displayDefaults: DisplayDefaultsView }
  /** Live favorites echo for the owning chat (reload-safe via `view`). */
  | { t: "model-favorites"; chatId: string; favorites: Record<string, readonly string[]> }
  /** `childId` scopes a child timeline op; absent = root. */
  | { t: "op"; chatId: string; childId?: string; rev: number; op: { kind: "append" | "patch" | "remove"; item?: ChatItemView; id?: string; patch?: ChatItemView; [k: string]: unknown } }
  /** This connection's first-unseen item changed. Per
   * connection only — an ack never reaches another tab. */
  | { t: "unseen"; chatId: string; firstUnseen: { itemId: string; revision: number } | null }
  /** Live load-overlay state for the named chat. Host-owned;
   * the renderer never clears it on its own. */
  | { t: "load/overlay"; chatId: string; up: boolean; label?: string | null }
  | {
      t: "turn";
      chatId: string;
      phase: string;
      ready: boolean;
      /** The header state line's refreshed shared word. */
      stateWord?: string | null;
      /** v2: host-built "N background tasks"; empty/absent = none. */
      backgroundText?: string | null;
      backgroundItems?: readonly BackgroundItemView[];
      /** The live turn's captured-cancel identity; null when
       * no live turn — the renderer echoes it verbatim on cancel, never a
       * fabricated target. */
      identity?: { generation: number; turnToken: number } | null;
      /** Host fact: the Send now control is offered (live v2 connection and busy for send). */
      sendNowOffered?: boolean;
      /** Host fact: Enter's busy-send mode is send-now while the control is offered. */
      sendNowDefault?: boolean;
      /** Host fact: the whole chat can be forked now; absent = never supported. */
      forkOffered?: boolean;
      /** The agent's account; null = nothing to show now, absent = never reported. */
      account?: AuthAccountView | null;
      /** The usage limits of that account; null and absent as above. */
      quota?: QuotaView | null;
    }
  /** v2: a background-work count change that does not move the turn. */
  | { t: "background"; chatId: string; text: string; items?: readonly BackgroundItemView[] }
  /** Prompt rejection feedback: reason to display + the dropped draft to restore. */
  | { t: "prompt-error"; chatId: string; reason: string; draft: string }
  /** `supported` — true/false = the connection's own prompt-capability
   * view says attachments are/are not usable; null = not yet known (hidden,
   * no note). Derived from the owning connection's initialize record, never
   * the capabilityCache. `pending` = host still reading. */
  | {
      t: "chat-attachments";
      chatId: string;
      supported: boolean | null;
      attachments: {
        id: string;
        name: string;
        size?: number;
        pending?: boolean;
        error?: string;
        /** Image-kind chip glyph marker only — never bytes or mime. */
        image?: boolean;
        /** A copied/unavailable chip's host state. Absent = ready. */
        state?: "pending" | "unavailable";
        /** Copy = pending on this copy; snapshot = bytes are gone;
         * Restart = old-runtime handle after a server restart. */
        reason?: "copy" | "snapshot" | "restart";
      }[];
      /** True while any image-kind draft sits on a
       * promptImage=false connection — drives the persistent sr-only note. */
      imageUnsupported?: boolean;
    }
  /** Inline chat-scoped Stop/Keep card for the named chat (never a modal). */
  | { t: "close/confirm"; chatId: string; /** Host-built reason; absent = the renderer's own sentence. */ text?: string }
  /** Inline auth card state for the named chat ("none" dismisses). */
  | AuthCardMessage
  /** One host sentence, typed by its catalog `code` (src/messages/noticeFrames.ts builds
   * it; `text` is the catalog sentence for the code and its params). Without a chat it is
   * one transient bar entry whose severity and lifetime come from the code's catalog entry.
   * A chat-scoped recovery refusal/stale notice names its chat and tone so the browser
   * renders one timeline row and announces it once. `childId` scopes a row to a displayed
   * child. */
  | {
      t: "notice";
      code: MessageCode;
      text: string;
      chatId?: string;
      childId?: string;
      tone?: "error" | "warning";
    }
  /** Host `MessageCenter` frames (messages refactor 3A): one message raised or
   * replaced (same key), one withdrawn, and the full set of host-owned messages
   * the receiving view should show (snapshot on presentation, resync, reconnect). */
  | MessageSetFrame
  | MessageClearFrame
  | MessagesSnapshotFrame
  /** The source's one-use duplicate ticket. Never a
   * credential — the receipt is the only thing the browser stores. */
  | { t: "tab/clone-ticket"; ticket: string; expiresAt: number }
  /** The source's mint/consume outcome (no ticket value). */
  | { t: "tab/clone-result"; outcome: "cloned" | "failed"; reason?: string }
  /** An unconsumed ticket expired; source only, no value. */
  | { t: "tab/clone-expired" }
  /** The consuming connection's explicit refusal. */
  | { t: "tab/clone-refused"; reason: "used" | "expired" | "foreign" }
  /** The consuming connection is bound to the ticket's project. */
  | { t: "tab/cloned"; projectId: string; canonicalDir: string }
  /** The resume handshake answer — exactly one per project
   * bind. `token` names this tab's server-owned context; it is never a
   * credential and never logged. `reason` explains a fresh replacement. */
  | { t: "tab/resume"; status: "resumed" | "fresh"; token: string; reason?: "unknown" | "duplicate" | "evicted" }
  /** A newer same-tab connection took over this tab context.
   * Terminal and content-free: no token, tab, chat, draft or receipt of the
   * new connection. The socket stays open; every later frame and command is
   * fenced. */
  | { t: "tab/superseded" }
  /** The tab-owned facts of a resume installed in place for
   * an already-mounted chat — this context's draft, its revision and the saved
   * viewport. Never another context's text. */
  | {
      t: "tab/restore";
      chatId: string;
      draft?: string;
      draftRevision: number;
      anchorItemId?: string;
      pinned?: boolean;
    }
  /** The requested root is no longer live, so no fresh snapshot
   * pair exists. Silent except for this one frame — never a replay. */
  | { t: "resync-failed"; chatId: string }
  /** The root this tab had selected ended while it was away.
   * Carries only the identity and the shared title — no successor is chosen. */
  | { t: "tab/ended"; chatId: string; title: string }
  /** Stop surface; carries the truthful count of still-queued
   * rows captured before retirement and whether the chat kept failed work. */
  | {
      t: "stop/stopped";
      chatId: string;
      recordId: string | null;
      draft: { kind: "present" | "absent" };
      clearedQueued?: number;
      clearedNext?: number;
      failedWork?: boolean;
    }
  /** Another tab's stop; carries the same stop facts. */
  | { t: "stop/ended"; chatId: string; clearedQueued?: number; clearedNext?: number; failedWork?: boolean }
  /** One submission's receipt. Presence only — never the
   * text, a descriptor or a draft. `accepted` follows every fresh acceptance;
   * exactly one settled outcome follows it. `reason` is host-fixed copy for a
   * definite failure, `restored` says whether the host put the text back. */
  | {
      t: "receipt";
      chatId: string;
      actionId: string;
      outcome: "accepted" | "sent" | "failed" | "uncertain";
      reason?: string;
      restored?: boolean;
      /** This settle has a chat-owned failed-work row. */
      failedWork?: true;
    }
  /** This tab context's unacknowledged receipts across
   * every chat plus the rejected-work rows. Pushed once after a resume tail
   * and empty when nothing is outstanding. */
  | {
      t: "receipts";
      receipts: readonly ReceiptFrameView[];
      rejected: readonly RejectedRowView[];
    }
  /** No receipt of this owner exists for the id — the answer
   * for an unknown, foreign or evicted id, so an id is never a credential. */
  | { t: "receipt-absent"; chatId: string; actionId: string }
  /** A rejected row was restored into this connection's
   * composer. The text crosses to the originating connection only. */
  | { t: "receipt-restored"; chatId: string; actionId: string; text: string }
  /** The restore changed nothing. */
  | {
      t: "receipt-restore-refused";
      chatId: string;
      actionId: string;
      reason: "draft-newer" | "not-presented" | "origin-ended";
    }
  /** Pinned removal confirmation card on the welcome view. */
  | { t: "remove/confirm-card"; agentName: string; liveChats: number }
  /** The pending permission/elicitation card set for the named chat
   * (empty array dismisses). Full state push, postAuthCard shape. */
  | {
      t: "interactions";
      chatId: string;
      interactions: PendingInteractionCard[];
      partialForms?: Record<string, PartialFormValues>;
      /** Settled permission audit records (pre-frozen cards). */
      settled?: SettledPermissionCard[];
      /** The owning connection generation of the pending root cards —
       * echoed by the standalone answer authority (a stale generation is
       * refused; root cards always belong to the current generation). */
      generation?: number;
      /** The chat-scoped toggle rides the same full-state push. */
      autoApprove?: boolean;
      /** Settled elicitation audit records (frozen cards). */
      settledElicitations?: SettledElicitationCard[];
    }
  /** The queued-prompt set for the named chat (full-state
   * push, `t:"interactions"` precedent). Bounded preview DTOs only — the
   * full text stays host-side; reload/`session/load` determinism comes from
   * the presentChat-tail replay of this same push. */
  | {
      t: "queued-prompts";
      chatId: string;
      count: number;
      /** `state` marks the row handing off to delivery;
       *  V9 (D6a): `sent` = the v2 request is out, insertion not yet observed. */
      items: QueuedPromptView[];
      /** Cause of the last membership change (host truth —
       * the renderer announces from this, not a delta heuristic). */
      lastDelta?: QueuedPromptDelta;
      /** The FIFO is paused after a user Stop (rows wait until resumed/cleared). */
      paused?: true;
      /** The agent stopped at a usage limit; answered by `chat/limit-continue` or `chat/limit-dismiss`. */
      limit?: UsageLimitView;
      /** Absent: the user is asked after a usage limit. Set by `chat/limit-auto`. */
      autoContinue?: AutoContinue;
      /** A live membership change push (absent on a snapshot tail). */
      live?: true;
      /** Host fact: the Send now control is offered (live v2 connection and busy for send). */
      sendNowOffered?: boolean;
      /** Host fact: Enter's busy-send mode is send-now while the control is offered. */
      sendNowDefault?: boolean;
    }
  /** Connection-scoped answer to `chat/queue-show`; never broadcast. */
  | ({
      t: "queued-prompt-text";
      chatId: string;
      id: string;
    } & (
      | { status: "present"; text: string }
      | { status: "absent" }
    ))
  /** Connection-scoped answer to `chat/prompts`, newest first. */
  | { t: "chat-prompts"; chatId: string; prompts: readonly EarlierPrompt[]; saving: boolean }
  /** Connection-scoped answer to `chat/list-files`: one directory below the
   * chat's own, for completing a path. Empty when it cannot be listed. */
  | { t: "chat-files"; chatId: string; path: string; entries: readonly FilesEntryView[] }
  /** Connection-scoped answer to the `chat/saved-prompt*` commands. */
  | ({ t: "saved-prompts"; chatId: string } & SavedPromptsAnswer)
  /** Connection-scoped answer to the `settings/permission-rule*` commands, and
   * sent after a rule was saved on a card. */
  | ({ t: "permission-rules"; projectId: string } & PermissionRulesAnswer)
  /** Shell-local acceptance answer for this connection's
   * pending send. Never host-posted; the browser delivers it directly. */
  | { t: "submission-state"; chatId: string; state: "accepted" | "refused" | "unconfirmed" }
  /** The shell marks host-refused handles on this tab's
   * displayed chips. Local only — the ids came from this connection's command. */
  | { t: "attachments-unavailable"; chatId: string; ids: string[]; reason: "restart" | "snapshot" }
  /** The shell placed recovered failed text in
   * this tab's composer; no host round-trip and no `chat/draft`. */
  | { t: "draft-recovered"; chatId: string; text: string; source?: "restore" | "recovery" }
  /** The chat-owned failed rows, chat-scoped. A
   * snapshot tail omits `live`/`inserted`; a live push sets `live`, and a
   * direct-send settle names its one inserted row so the renderer announces
   * exactly once. */
  | {
      t: "failed-work";
      chatId: string;
      rows: FailedWorkRowView[];
      live?: true;
      inserted?: { itemId: string; outcome: "failed" | "uncertain"; via: "queued" | "direct" };
      /** Present only when Retry is host-gated open for this chat. */
      retry?: true;
    }
  /** Exactly one answer to an accepted
   * recovery/discard/lookup, sent only to the acting connection. `text` rides
   * only a successful recovery; the destination is always this connection's
   * own draft or retained slot. */
  | {
      t: "failed-work-outcome";
      chatId: string;
      recoveryId: string;
      kind: "recovered" | "discarded" | "retried" | "pending" | "conflict" | "failed" | "unknown" | "refused";
      itemId?: string;
      destination?: "draft" | "retained";
      recordId?: string;
      text?: string;
      resolution?: "direct" | "replace" | "append";
      destinationRevision?: number;
      reason?: string;
    }
  /** A host refusal of `chat/send` reaches the acting
   * connection only; nothing was queued and no draft was consumed.
   * `ids` echoes only the bounded handle strings this
   * connection just sent — never a path, name or byte. */
  | { t: "submission-refused"; chatId: string; actionId: string; reason: string; ids?: string[] }
  /** The browser host refused a file-manager URI paste or an attachment handle.
   * Carries a bounded chat id and a reason code only — never a uri, file
   * name, path or log line. The sentence travels as a host field message (4F);
   * `ids` names the chips this tab marks, the same bounded echo as above. */
  | { t: "attachment-refused"; chatId: string; reason: "uri-only" | "old-runtime" | "unavailable"; ids?: string[] }
  /** The host opener failed for a pending URL card — the card
   * shows the inline failure line; accept was NOT sent. */
  | { t: "url-open-result"; chatId: string; interactionId: string; ok: boolean; reason?: string }
  | { t: "open-location-result"; chatId: string; toolCallId?: string; interactionId?: string; locationIndex: number; path: string; ok: boolean; reason?: string }
  /** 53: one directory listing; every path is project-relative and
   * "/" separated. Entries are display rows only; every open re-checks. */
  | { t: "files/listing"; projectId: string; path: string; entries: FilesEntryView[] }
  /** 53: one whole contained file. `text` is inert (textContent only). */
  | { t: "files/content"; projectId: string; path: string; text: string; lineCount: number }
  /** 53: a typed refusal; a reason code, never a message or absolute path. */
  | { t: "files/refused"; projectId: string; request: "list" | "read"; path?: string; reason: FilesRefusal }
  /** 53: a stored transcript location resolved host-side to a
   * project-relative path. The client opens the region and issues files/read. */
  | { t: "files/open"; projectId: string; path: string; line?: number }
  /** Reset-all finished on the server: every tab clears its browser keys and
   * waits for the restarted server. `initiator` is true for the tab that sent
   * the intent (it shows the failures in a blocking dialog). `runtime` is the
   * dying process's tag (RUNTIME_TAG_HEADER); the restarted server differs. */
  | { t: "app/reset-done"; ok: boolean; failures: AppResetFailure[]; initiator: boolean; runtime?: string }
  /** A reset-all intent was refused; no mutation. Other frames during a reset are dropped silently. */
  | { t: "app/reset-refused"; reason: string }
  | CapturedBodyAnswerFrame
  | CapturedBodyRefusalFrame
  | CapturedBodyCopyOutcomeFrame
  | CapturedCopyTextFrame
  /** An option RPC failed — the panel rolls back via state replay; the
   * sentence travels as a field-scoped host message (4B), never a global modal. */
  | { t: "option-error"; chatId: string; optionName: string; reason: string }
  /** Recovery card state for the named chat. Host-computed
   * from the chat's session binding; kind "none" dismisses. The renderer
   * composes the approved 06.2-UI-SPEC copy from these fields only. */
  | {
      t: "recovery";
      chatId: string;
      kind: "open-failed" | "restore-failed" | "unsupported" | "gone" | "none";
      agentName: string;
      agentDisplayName: string;
      cwd: string;
      /** The inline context-loss confirmation is armed (host-owned, consumed once). */
      confirmNewSession?: boolean;
    }
  /** The host-armed Restart confirmation lease for a named
   * chat's live turn (running or never-settling cancellation). Host-owned;
   * a message without `confirmRestart` withdraws it. The standing offer
   * lives on the stalled warning and the agent overview, not the timeline. */
  | {
      t: "restart";
      chatId: string;
      agentName: string;
      agentDisplayName: string;
      cwd: string;
      confirmRestart?: boolean;
    }
  /** Independent inactivity health for the named chat. Host-computed
   * by the observe-only watchdog; null/healthy dismisses the warning. Never
   * a turn/lifecycle state — the warning is detail, not truth. */
  | {
      t: "turn-health";
      chatId: string;
      health: TurnHealthView | null;
      /** The user dismissed this stall episode. */
      dismissed: boolean;
    };

/** The browser-safe "possibly stalled" projection. Silence is not
 * evidence of failure — the copy must communicate the uncertainty. */
export type TurnHealthView = {
  thresholdSeconds: number;
  secondsSinceProgress: number;
};

export type RecoveryKind = "open-failed" | "restore-failed" | "unsupported" | "gone" | "none";

/** The recovery projection the validator checks intents against. */
export type RecoveryGate = {
  chatId: string;
  /** A retryable failure (original establishment retained). */
  retryable: boolean;
  /** Starting a separate fresh conversation is offered for this state. */
  offersNewSession: boolean;
};

/** Host-computed URL safety facts. Codes only — the renderer
 * supplies the wording, and the scheme gate (not a warning) controls opening. */
export type UrlWarning = "non-https" | "punycode" | "userinfo" | "ip-literal";

/** One pending interaction card — host-computed display data only. */
export type PendingInteractionCard =
  | {
      kind: "permission";
      /** The frozen owning child — present only on
       * child-owned cards; answers from the child view target it. */
      childId?: string;
      interactionId: string;
      interactionOrder?: number;
      afterItemId?: string | null;
      title: string;
      toolKind: string;
      /** Host-stringified, wire-bounded; the renderer truncates for display. */
      rawInput: string;
      locations: { path: string; line?: number }[];
      options: { optionId: string; name: string; kind: string }[];
      /** The "always allow" rule this card can offer, in full. Saving it also
       * answers this request with `optionId`. */
      rule?: PermissionRuleOffer;
      /** The typed wire owner id (verbatim string|number) — echoed by
       * the standalone authority against the live pending card; strictly
       * typed, never coerced. */
      requestId?: string | number;
    }
  | {
      kind: "elicitation";
      /** The frozen owning child — see permission variant. */
      childId?: string;
      /** Preceding transcript item; null means before the first item. */
      afterItemId?: string | null;
      interactionId: string;
      interactionOrder?: number;
      mode: string;
      message: string;
      /** Host-rendered Markdown for the question body (`.card-message`). */
      messageHtml?: string;
      /** form mode: host-parsed schema fields (mapping lives host-side). */
      fields?: ElicitationFieldView[];
      required?: string[];
      /** form mode: required names with no renderable control (accept blocked). */
      unsupportedRequired?: string[];
      /** form mode: no accept path exists — Decline/Cancel only. */
      unconstructable?: "malformed-schema" | "no-renderable-fields";
      /** url mode: full URL plus host-precomputed display/safety parts. */
      url?: string;
      urlHost?: string;
      urlOpenable?: boolean;
      /** url mode: host-computed safety facts; wording stays in the renderer. */
      urlWarnings?: UrlWarning[];
      /** url mode: the ACP elicitationId (opaque, completion matching only). */
      elicitationId?: string;
      /** The typed wire owner id, echoed verbatim through the standalone
       * authority (mirrors the permission variant's requestId). */
      requestId?: string | number;
    };

/** A settled permission card — what was granted stays visible. */
export type SettledPermissionCard = {
  interactionId: string;
  interactionOrder?: number;
  afterItemId?: string | null;
  title: string;
  toolKind?: string;
  rawInput?: string;
  locations?: { path: string; line?: number }[];
  options: { optionId: string; name: string; kind: string }[];
  chosenOptionId: string;
  autoPicked: boolean;
  /** Host-decided provenance of an automatic approval. The
   * renderer maps this field only; undefined means no source line at all. */
  autoApprovalSource?: AutoApprovalSource;
  /** The rule behind an automatic approval, in one line. */
  autoApprovalRule?: string;
  outcome?: "answered" | "cancelled";
};

/** A settled elicitation card — frozen outcome plus the URL card's
 * completion flag (elicitation/complete). */
export type SettledElicitationCard = {
  afterItemId?: string | null;
  kind: "elicitation";
  interactionId: string;
  interactionOrder?: number;
  mode: string;
  message: string;
  /** Host-rendered Markdown for the question body (`.card-message`). */
  messageHtml?: string;
  url?: string;
  urlHost?: string;
  urlOpenable?: boolean;
  elicitationId?: string;
  outcome: "accept" | "decline" | "cancel" | "cancelled";
  finished?: boolean;
};

/** ACP EnumOption (protocol v1): const value + human-readable title, and an
 * optional description. `value` is the wire constant (often an opaque index);
 * `label` is what the user must see. */
export type ElicitationOptionView = {
  value: string;
  label: string;
  description?: string;
};

export type ElicitationFieldView = {
  name: string;
  label: string;
  /** The schema's `description`. Agents put the question here or in the label. */
  help?: string;
  control: "text" | "number" | "checkbox" | "select" | "multi";
  required: boolean;
  defaultValue?: string | number | boolean | string[];
  pattern?: string;
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  integer?: boolean;
  minItems?: number;
  maxItems?: number;
  options?: ElicitationOptionView[];
  /** Declared option count before the display cap; `options` may be shorter. */
  optionsTotal?: number;
};

/** The validator's projection of a stored ToolItem — bounded ids and
 * availability flags only; the raw text never crosses this gate shape. */
export type ToolItemGate = {
  toolCallId: string;
  locations: readonly { path: string; line?: number }[];
  /** available = neither body truncation-flagged and newText present. */
  diffs: readonly { available: boolean }[];
  hasRawInput: boolean;
  hasRawOutput: boolean;
  /** v2: the reducer row id the cancel intent names. Absent on v1 rows
   *  (their items never offer item cancel). */
  id?: string;
  /** v2: the row currently offers a Stop (terminal or tool-call marker). */
  cancel?: boolean;
};

import type { AgentLiteralFormValues } from "../discovery/agentConfig.js";
import type { SessionOptionsView, SlashCommandView } from "../domain/acpProjection.js";

/** The browser view→host command envelope. Authority fields
 * ride alongside the shared intent fields; the host revalidates every one
 * against live membership before any dispatch. */
export type ViewCommandEnvelope = {
  command: string;
  /** Owning project runtime — never a browser-supplied focus. */
  projectId?: string;
  /** Owning browser tab; must match the connection's own tab identity. */
  tabId?: string;
  /** The browser tab's stored resume token. It names a
   * server-owned tab context inside this already-authorized session; the
   * server decides whether it resumes or is replaced. */
  resumeToken?: string;
  /** The chat this page already has mounted. Equal to the
   * resumed context's selection → the server installs the snapshot in place
   * instead of posting `view show-chat`; anything else is treated as absent. */
  mountedChatId?: string;
  /** `webview/ready` after a switch of project: the live chat to show instead
   * of the one this tab showed last there, and optionally its subagent. */
  openChatId?: string;
  openChildId?: string;
  chatId?: string;
  /** Typed request owner — string and number ids stay distinct. */
  requestId?: string | number;
  /** Live chat generation; a stale value retires the command. */
  generation?: number;
  /** Captured turn token (cancellation targets the captured turn). */
  turnToken?: number;
  [intentField: string]: unknown;
};
