// The timeline's value types: items, ops, envelopes and the reducer contract.
// Split from reducer.ts unchanged.

import type { ConfigOptionView, SlashCommandView } from "../domain/acpProjection.js";
import type { NormalizedRole, NormalizedUpdate, Patch } from "../protocol/normalized.js";

/** Tool row status vocabulary; protocol statuses map onto these. */
export type ToolRowStatus = "running" | "paused" | "done" | "failed" | "cancelled" | "cancel-requested";

/** Host stamp assigned once at accept; optional so legacy
 * snapshots and hand-written fixtures restore without re-stamping. */
export interface TimelineStamp {
  createdAt?: number;
  createdAtLabel?: string;
  /** On the last row of a turn this host saw from its prompt to its end: how
   * long the turn took, waiting for the user included. Never on replayed rows. */
  turnMs?: number;
}

/** What forking at a message row offers: resend this prompt in a new chat, or
 * continue from this reply in a new chat. */
export type ForkAction = "edit" | "branch";

export interface UserItem extends TimelineStamp {
  type: "user";
  id: string;
  text: string;
  /** The agent-owned messageId when the row was streamed with one. */
  messageId?: string;
  /** Echo labels (basename + kind only — never a path);
   * rides the same echo envelope as the text. */
  /** Image attachments carry a host-validated inline preview
   * (validated result only — the raw base64 input is never persisted). */
  attachments?: UserEchoAttachment[];
  /** Sent into a turn that was already running, so no turn begins here. */
  joined?: true;
  /** Present while the agent offers a fork point for this row. */
  forkAction?: ForkAction;
  /** The conversation can go back to before this prompt, or is doing so now. */
  rewind?: "offered" | "running";
}
/** A user-echo attachment entry. `image` is the send-time
 * input (raw base64 + declared mime) consumed by echoUser and stripped from
 * the persisted form; `preview` is the validateImageBlock accept payload
 * (alt overridden with the attachment name) stored on accept only. */
export interface UserEchoAttachment {
  name: string;
  kind: string;
  image?: { data: string; mimeType: string };
  preview?: { src: string; width: number; height: number; size: number; hash: string; alt: string; title: string };
}
export interface AgentItem extends TimelineStamp { type: "agent"; id: string; text: string; html: string; messageId?: string; forkAction?: ForkAction; }
export interface ThoughtItem extends TimelineStamp {
  type: "thought"; id: string; text: string; html: string;
  messageId?: string;
  /** Host epoch-ms of the run end; absent while the run is open. */
  endedAt?: number;
}
export interface ToolItem extends TimelineStamp {
  type: "tool";
  id: string;
  toolCallId: string;
  title: string;
  kind: string;
  status: ToolRowStatus;
  content: string;
  /** Host-rendered Markdown of the current capped content — the only HTML the webview consumes for tool rows. */
  html: string;
  /** Host-capped raw detail (escaped-text path, never markdown). */
  rawInput?: string;
  rawInputHtml?: string;
  rawInputTruncated?: boolean;
  rawOutput?: string;
  rawOutputHtml?: string;
  rawOutputTruncated?: boolean;
  /** Agent-reported locations — path verbatim, host-validated on open. */
  locations?: ToolLocationView[];
  /** Captured diff blocks (path + capped bodies + escaped html). */
  diffs?: ToolDiffBlock[];
  /** Content order of non-text entries (diff previews + labels). */
  blocks?: ToolBlockView[];
  /** v2: held display terminals referenced by this row's content, in
   *  first-reference order. Absent on v1 rows. */
  terminals?: ToolTerminalView[];
  /** v2: the terminal ids this row's content references. Kept so a terminal
   *  whose state arrives later can rebuild `terminals` without the agent
   *  resending the tool call. */
  terminalRefs?: string[];
  /** v2: the tool call's own effective `capabilities.cancel` — true only while
   *  it is advertised AND the call is not final. */
  canCancel?: boolean;
  /** v2: the advertised marker itself, kept so a later status patch can
   *  recompute `canCancel` without the agent resending capabilities. */
  cancelAdvertised?: boolean;
}
/** Collapsed stderr marker. */
export interface StderrItem extends TimelineStamp { type: "stderr"; id: string; text: string; }
export interface CrashItem extends TimelineStamp {
  type: "crash"; id: string; text: string;
  /** The host raised the bar message for this row (messages refactor 4A): the client adapter derives none. */
  raised?: true;
}
/** Labeled placeholder row for non-text content blocks and minimal variants. */
export interface PlaceholderItem extends TimelineStamp {
  type: "placeholder"; id: string; label: string;
  /** Machine reject reason — set only for image rejects. */
  reason?: string;
  /** The keyed message whose chunk produced this row, when it carried an id. */
  messageId?: string;
  /** The role of that message (the row itself is not a message row). */
  messageRole?: NormalizedRole;
}
/** A validated agent image — host-built data: URI, sniffed mime only. */
export interface ImageItem extends TimelineStamp {
  type: "image"; id: string; src: string; width: number; height: number; size: number; hash: string;
  /** Additive optional presentation fields — host-built at
   * the accept site; absent on older snapshots (renderer falls back). */
  alt?: string;
  title?: string;
  animated?: boolean;
  playLabel?: string;
  /** The keyed message whose chunk produced this row, when it carried an id. */
  messageId?: string;
  /** The role of that message (the row itself is not a message row). */
  messageRole?: NormalizedRole;
}
export interface NoticeItem extends TimelineStamp {
  type: "notice";
  id: string;
  text: string;
  /** Tone for text-plus-color notice styling. */
  tone?: "error" | "warning";
  /** 11px sub-line (resume notice copy line 2; an agent error's attributed detail). */
  subLine?: string;
  /** The host raised the bar message for this row (messages refactor 4A): the client adapter derives none. */
  raised?: true;
}

/** Plan vocabularies; v2 enums are open, so unknown values are kept as text. */
export type PlanEntryStatus = "pending" | "in_progress" | "completed" | "cancelled" | (string & {});
export type PlanEntryPriority = "high" | "medium" | "low" | (string & {});

/** Host-normalized plan entry — strings are built here, never in the webview. */
export interface PlanEntryView {
  content: string;
  status: PlanEntryStatus;
  priority: PlanEntryPriority;
  glyph: string;
  statusLabel: string;
  priorityLabel: string;
  /** v2: false when the agent sent a value outside the known vocabulary.
   *  Absent on v1 rows (their vocabulary is closed). */
  statusKnown?: boolean;
  priorityKnown?: boolean;
}

/** A plan entity keyed by planId; replaced wholesale. */
export interface PlanItem extends TimelineStamp {
  type: "plan";
  id: string;
  entries: PlanEntryView[];
  emptyLabel: string;
  /** Markdown plan: host-rendered through the agent-text sanitizer. */
  markdownHtml?: string;
  /** Markdown plan source (kept beside markdownHtml for the Markdown export). */
  markdown?: string;
  /** The file that holds a Markdown plan, when the agent named one. */
  path?: string;
  /** The agent-owned planId; absent for v1's `plan`, whose keys are synthetic. */
  planId?: string;
}

/** The agent shortened its context here; keyed by the agent-owned compactionId. */
export interface CompactionItem extends TimelineStamp {
  type: "compaction";
  id: string;
  compactionId: string;
  /** Open enum: in_progress, completed, failed, cancelled or the agent's own word. */
  status: string;
  /** Host-built words for the status. */
  label: string;
  /** What the agent kept, as Markdown; empty when it sent no summary. */
  text: string;
  html: string;
  error?: string;
}

/** A `locations` entry — line is a 1-based integer, optional. */
export interface ToolLocationView { path: string; line?: number }
/** A captured diff block; bodies are host-capped + escaped. */
export interface ToolDiffBlock {
  path: string;
  /** Null for new files (protocol); capped at RAW_DETAIL_CAP. */
  oldText: string | null;
  newText: string;
  oldTruncated: boolean;
  newTruncated: boolean;
  /** Escaped-text bodies — the webview consumes these directly. */
  oldHtml: string | null;
  newHtml: string;
  previewHtml: string;
  /** v2: structured `changes`; presence marks this block as v2. */
  changes?: ToolDiffChangeView[];
  /** v2: parsed git_patch sections; absent when there is no usable patch. */
  files?: ToolPatchFileView[];
  /** v2: the raw patch text (already capped) for captured bodies. */
  patchText?: string;
  /** v2: host-escaped raw patch text, shown when the patch is malformed. */
  patchHtml?: string;
  patchTruncated?: boolean;
  patchInvalid?: boolean;
}
export interface ToolDiffChangeView {
  operation: string;
  /** Display word (Added/Deleted/Modified/Moved/Copied) or the raw value. */
  label: string;
  path: string;
  oldPath?: string;
  fileType?: string;
}
export interface ToolPatchHunkView {
  header: string;
  lines: Array<{ op: " " | "+" | "-"; text: string; oldNo?: number; newNo?: number }>;
}
export interface ToolPatchFileView {
  path: string;
  oldPath?: string;
  operation?: string;
  hunks: ToolPatchHunkView[];
}
/** Non-text content entries in arrival order (nothing dropped). */
export type ToolBlockView =
  | { kind: "diff"; index: number }
  | { kind: "label"; label: string }
  | ToolSessionBlock;

/** Another session this call works on. `open` is there once the session is one
 *  the user can go to: a subagent, or without a `childId` the root conversation. */
export interface ToolSessionBlock {
  kind: "session";
  sessionId: string;
  label: string;
  open?: { childId?: string };
}
/** What a session id stands for in this chat. */
export type SessionTarget = { readonly label: string; readonly childId?: string };

/** One rendered agent-owned terminal (v2 only). Host-computed strings; the
 *  renderer never formats status text itself. */
export interface ToolTerminalView {
  terminalId: string;
  command?: string;
  cwd?: string;
  text: string;
  truncated: boolean;
  status: "running" | "exited";
  statusLabel: string;
  exitCode?: number;
  signal?: string;
  /** `terminal/cancel` is offered (advertised marker AND not exited). */
  canCancel: boolean;
}

/** A directed inter-session message entry — keyed by the
 * enclosing session + messageId, separate from human/agent kinds. Labels and
 * link states are host-computed at reduce time; the renderer never formats. */
export interface DirectedMessageItem extends TimelineStamp {
  type: "sessionMessage";
  id: string;
  messageId: string;
  participants: { sender?: string; recipient?: string };
  references: {
    senderMessageId?: string;
    recipientMessageId?: string;
    state: "none" | "linked" | "unlinked" | "disabled";
  };
  content: string;
  html: string;
  label: string;
  identity: "pending" | "known";
  /** Host-computed navigation affordance — linkable marks the
   * counterpart view reachable at click time; linkTitle is the explanatory
   * string for the inert states (empty when linkable). */
  link?: { linkable: boolean; linkTitle: string };
  meta?: Record<string, unknown>;
}

export type TimelineItem =
  | UserItem | AgentItem | ThoughtItem | ToolItem
  | StderrItem | CrashItem | PlaceholderItem | NoticeItem | ImageItem
  | DirectedMessageItem | PlanItem | CompactionItem;

export type TimelineOp =
  | { kind: "append"; item: TimelineItem }
  | { kind: "patch"; id: string; patch: Partial<TimelineItem> }
  | { kind: "remove"; id: string };

/** Resolved context-window usage (per-chat metadata, never a timeline row);
 * an absent member is not held — cleared, or never reported. */
export type UsageInfo = {
  used?: number;
  size?: number;
  cost?: { amount: number; currency: string };
};

/** One usage update as three independent patches; the reducer holds no
 * previous usage, so `keep`/`clear` resolve at the record owner. */
export type UsageOp = {
  kind: "usage";
  used: Patch<number>;
  size: Patch<number>;
  cost: Patch<unknown>;
};

/** Ops apply() may produce beyond the timeline rows (single rev space). */
export type SessionMetaOp =
  | UsageOp
  /** Title and/or the agent's session `updatedAt` (epoch ms). Both are
   * optional; a value-free update produces no envelope. */
  | { kind: "meta"; title?: string; updatedAt?: number }
  | { kind: "commands"; commands: SlashCommandView[] }
  | { kind: "options"; configOptions?: ConfigOptionView[]; currentModeId?: string };

export interface Envelope {
  chatId: string;
  rev: number;
  op: TimelineOp | SessionMetaOp;
}

/** What the timeline knows about one listed background tool call. */
export type BackgroundToolFacts = {
  rowId: string;
  title: string;
  /** The agent's last status word, untranslated. */
  status?: string;
  canStop: boolean;
};
/** What the timeline knows about one listed background terminal. */
export type BackgroundTerminalFacts = {
  command?: string;
  cwd?: string;
  statusLabel: string;
  rowId?: string;
  /** Stop on `rowId` would reach exactly this terminal. */
  canStop: boolean;
};

export interface TimelineReducer {
  /** There are two accepted shapes: a parsed v1 `session/update` payload
   * (adapted here) and a `NormalizedUpdate` (V4+ wires it directly). */
  apply(update: NormalizedUpdate): Envelope | null;
  /** True when the last `apply` accepted the update but only queued its
   * presentation (so it returned null); callers still observe accepted work. */
  lastApplyDeferred(): boolean;
  boundary(): void;
  /** Present every queued streamed patch now (scheduler mode); returns
   * the flushed envelopes. No-op without a scheduler. */
  flushPresentation(): Envelope[];
  /** Drop queued streamed presentations without running them. */
  invalidatePresentation(): void;
  markToolsCancelRequested(): Envelope[];
  /** Roll the item list back to a previously captured
   * snapshot() — a failed/cancelled load discards its partial replay. The
   * fresh snapshot must be re-posted by the host (snapshot replay path). */
  restore(items: readonly TimelineItem[]): void;
  /** Replayed tool_call rows may arrive without terminal
   * updates — settle running rows as done so no phantom spinner remains. */
  closeOpenRuns(): Envelope[];
  /** 25 review N-01: settle ONLY the open thought run, leaving tool rows
   * untouched — child lifecycle turns must never rewrite tool outcomes. */
  finalizeThought(): Envelope | null;
  /** The agent is gone or confirmed a Stop: no end will come for a compaction
   * that still runs. Should one come after all, it replaces this. */
  cancelCompactions(): Envelope[];
  /** Host-appended row (crash/stderr/notice): closes any active text and
   * becomes part of the timeline — snapshot replay keeps host rows too. */
  hostAppend(item: TimelineItem): TimelineOp | null;
  /** `hostAppend` as an envelope of this reducer's own rev space (a child node's rows). */
  hostAppendEnvelope(item: TimelineItem): Envelope;
  /** Client-owned echo of the sent prompt — a user row appended at
   * send time; a live-turn agent user_message_chunk claims (patches) it
   * instead of appending a duplicate. */
  echoUser(text: string, attachments?: UserEchoAttachment[], options?: { bindByMessageId?: boolean }): TimelineOp;
  /** Drop an unclaimed prompt echo — the prompt never reached the
   * agent (auth gate / transport failure), so no user row may remain. */
  dropEcho(): TimelineOp | null;
  /** v2: remember the agent-owned messageId of the inserted prompt so
   * later user message updates/chunks patch the echo row instead of creating
   * a duplicate. The row stays claimable after the prompt response. */
  bindEcho(messageId: string): void;
  /** Close the echo claim window at the prompt-response turn
   * boundary — the row stays, but a later unrelated user chunk from another
   * turn must not overwrite it. */
  settleEcho(): void;
  /** Append/patch a directed-message item (whole item replacement —
   * directedMessages computes the state; the reducer owns item identity). */
  applyDirectedMessage(item: DirectedMessageItem): Envelope | null;
  /** v2: the live cancel target of a tool row, re-read from the entity
   *  state at send time (advertised marker AND not final). `undefined` means
   *  the row is gone or no item currently offers cancellation. */
  cancelTargetOf(toolRowId: string): { terminalId: string } | { toolCallId: string } | undefined;
  /** v2: the tool calls the agent lists as background work. They are live
   *  whatever the turn does: the local "unfinished means over" rules skip them,
   *  and one those rules already closed is running again. */
  setBackgroundTools(toolCallIds: readonly string[]): Envelope[];
  /** Look the sessions named by tool calls up again: subagents came or got a new title. */
  refreshSessionLinks(): Envelope[];
  backgroundTool(toolCallId: string): BackgroundToolFacts | undefined;
  backgroundTerminal(terminalId: string): BackgroundTerminalFacts | undefined;
  /** The live rows in order: no copy and no presentation flush. Read-only. */
  rows(): readonly TimelineItem[];
  /** The row showing an entity, by the cursor anchor's type and id. */
  rowOfEntity(type: "user_message" | "agent_message" | "agent_thought" | "session_message" | "tool_call" | "compaction", id: string): string | undefined;
  /** The first row of an entity shown as several rows, else `rowOfEntity`. */
  firstRowOfEntity(type: "user_message" | "agent_message" | "agent_thought" | "session_message" | "tool_call" | "compaction", id: string): string | undefined;
  /** The last row of an entity, including its image/placeholder rows; else `rowOfEntity`. */
  lastRowOfEntity(type: "user_message" | "agent_message" | "agent_thought" | "session_message" | "tool_call" | "compaction", id: string): string | undefined;
  /** Set or clear a message row's fork and rewind actions; null when nothing changed. */
  setRowActions(rowId: string, actions: Pick<UserItem, "forkAction" | "rewind">): TimelineOp | null;
  /** Put the time of the turn that just ended on its last row. */
  setTurnTime(ms: number): TimelineOp | null;
  /** The last prompt row was sent into a running turn. */
  markJoined(rowId: string): void;
  /** Remove the rows a rewind to `index` ends, with everything held for them. */
  rewindTo(index: number): TimelineOp[];
  snapshot(): TimelineItem[];
}

/** The shared root-tree image budget — one delta-based
 * counter per ChatAggregate, threaded to the root reducer and every child
 * reducer. Delta-only API: no single reducer can zero the shared total. */
export interface TimelineBudget {
  current(): number;
  add(delta: number): void;
}
