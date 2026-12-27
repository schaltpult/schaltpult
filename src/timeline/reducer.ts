import { renderMarkdown } from "./markdown";
import { formatCreatedAt } from "./createdAt";
import { canonicalMime } from "../attachments/sniff.js";
import { validateImageBlock, type ImageBlockVerdictAccept } from "./imageIngress.js";
import {
  type NormalizedCompaction,
  type NormalizedContentBlock,
  type NormalizedMessage,
  type NormalizedMessageChunk,
  type NormalizedOptions,
  type NormalizedPlan,
  type NormalizedRole,
  type NormalizedSessionInfo,
  type NormalizedTerminalFields,
  type NormalizedTool,
  type NormalizedToolContentChunk,
  type NormalizedToolFields,
  type NormalizedUpdate,
  type Patch,
} from "../protocol/normalized.js";
import { compactionLabel } from "../presentation/compactionText.js";
import type { PresentationScheduler } from "./presentationScheduler.js";
import { noopLog, type Log } from "../util/log.js";
import { createTerminalTranscript, type TerminalTranscript } from "./terminalTranscript.js";
import { normalizePlanEntries } from "./planEntries.js";
import {
  accumulateToolContent,
  capToolText,
  isLiveToolStatus,
  parseLocations,
  parseRawDetail,
  toolContent,
  toolStatus,
  type ToolContentAccumulator,
} from "./toolContent.js";
import { usageOp } from "./usage.js";
import type {
  AgentItem,
  CompactionItem,
  Envelope,
  ImageItem,
  NoticeItem,
  PlaceholderItem,
  PlanItem,
  SessionMetaOp,
  SessionTarget,
  ThoughtItem,
  TimelineBudget,
  TimelineItem,
  TimelineOp,
  TimelineReducer,
  ToolBlockView,
  ToolItem,
  ToolTerminalView,
  UserEchoAttachment,
  UserItem,
} from "./types.js";

/** `[image]`-style labels for non-text content blocks. An agent may send block types we do not know: name them, at a bounded length. */
function placeholderLabel(blockType: string): string {
  return `[${blockType.replace(/\s+/g, " ").slice(0, 64)}]`;
}

export function createTimelineReducer(
  chatId: string,
  opts?: {
    render?: (text: string) => string;
    log?: Log;
    /** Coalesce streamed presentation before Markdown/emission. */
    scheduler?: PresentationScheduler;
    /** Flushed presentation envelopes (scheduler mode only). */
    onPresent?: (envelope: Envelope) => void;
    /** Shared budget — when present all image-budget reads
     * and writes go through it; when absent the closure-private counter
     * behaves exactly as before (root-only users unchanged). */
    budget?: TimelineBudget;
    /** The session a tool call refers to, when the user can go to it. */
    sessionTarget?: (sessionId: string) => SessionTarget | undefined;
    /** Host clock — injected for deterministic tests. */
    now?: () => number;
  },
): TimelineReducer {
  const render = opts?.render ?? renderMarkdown;
  const log = opts?.log ?? noopLog;
  const scheduler = opts?.scheduler;
  const onPresent = opts?.onPresent;
  const budget = opts?.budget;
  const now = opts?.now ?? Date.now;
  const items: TimelineItem[] = [];
  type Identity = { type: "anonymous" } | { type: "explicit"; value: string };
  type ActiveText = { type: "closed" } | { type: "text"; identity: Identity; item: AgentItem | UserItem | ThoughtItem };
  let active: ActiveText = { type: "closed" };
  /** The thought the agent has not finished; rows of others do not end it. */
  let openThought: ThoughtItem | null = null;
  const byToolCallId = new Map<string, ToolItem>();
  /** The agent's last status word per tool call: the row status is coarser. */
  const agentToolStatus = new Map<string, string>();
  let backgroundTools: ReadonlySet<string> = new Set();
  /** Calls that refer to a session. */
  const sessionTools = new Set<string>();
  /** Keyed message entities (v2 entity rule: unique per role + messageId).
   * v1 chunk merging stays gated by `active` so interleaved same-id chunks
   * keep producing the rows they produced before the normalized model; the
   * index is what whole-message upserts (V5) address. */
  const messages = new Map<string, AgentItem | UserItem | ThoughtItem>();
  /** Every row of each keyed message, in timeline order: its message rows
   * plus the image and placeholder rows that arrived in it. */
  const messageRows = new Map<string, TimelineItem[]>();
  function messageRefOf(item: TimelineItem): { role: NormalizedRole; messageId: string } | undefined {
    if (item.type === "user" || item.type === "agent" || item.type === "thought") {
      return item.messageId !== undefined ? { role: item.type, messageId: item.messageId } : undefined;
    }
    if ((item.type === "image" || item.type === "placeholder")
      && item.messageId !== undefined && item.messageRole !== undefined) {
      return { role: item.messageRole, messageId: item.messageId };
    }
    return undefined;
  }
  function lastMessageRowOf(rows: readonly TimelineItem[]): AgentItem | UserItem | ThoughtItem | undefined {
    for (let i = rows.length - 1; i >= 0; i--) {
      const row = rows[i]!;
      if (row.type === "user" || row.type === "agent" || row.type === "thought") return row;
    }
    return undefined;
  }
  function bindMessageRow(role: NormalizedRole, messageId: string, item: TimelineItem): void {
    const key = messageKey(role, messageId);
    let rows = messageRows.get(key);
    if (rows === undefined) {
      rows = [];
      messageRows.set(key, rows);
    }
    if (!rows.includes(item)) rows.push(item);
    if (item.type === "user" || item.type === "agent" || item.type === "thought") messages.set(key, item);
  }
  function unbindMessageRow(item: TimelineItem): void {
    const ref = messageRefOf(item);
    if (ref === undefined) return;
    const key = messageKey(ref.role, ref.messageId);
    const rows = messageRows.get(key);
    if (rows === undefined) return;
    const kept = rows.filter((row) => row !== item);
    if (kept.length === 0) {
      messageRows.delete(key);
      messages.delete(key);
      return;
    }
    messageRows.set(key, kept);
    const last = lastMessageRowOf(kept);
    if (last !== undefined) messages.set(key, last);
    else messages.delete(key);
  }
  function messageRoleForEntity(type: Parameters<TimelineReducer["rowOfEntity"]>[0]): NormalizedRole | undefined {
    switch (type) {
      case "user_message": return "user";
      case "agent_message": return "agent";
      case "agent_thought": return "thought";
      default: return undefined;
    }
  }
  /** Keyed plan entities; v1's per-user-turn id makes the old reset natural. */
  const plans = new Map<string, PlanItem>();
  const compactions = new Map<string, CompactionItem>();
  /** v2 display terminal state (not a timeline row). */
  type TerminalEntry = {
    command?: string;
    cwd?: string;
    transcript: TerminalTranscript;
    /** The advertised `capabilities.cancel` marker (not yet effective). */
    cancelAdvertised: boolean;
  };
  /** Keyed by the agent-owned id. A terminal gets a row only through a tool
   *  content reference, and state is kept regardless so a late reference (or
   *  replay) renders the output that already arrived. */
  const terminals = new Map<string, TerminalEntry>();
  let seq = 0;
  let rev = 0;
  /** The last apply coalesced its presentation instead of returning an envelope. */
  let deferredApply = false;
  /** Cumulative accepted image bytes, recounted in restore(). */
  let imageBudgetUsed = 0;
  /** The v1 user-turn number behind `v1:<turn>` plan ids. */
  let userTurnSeq = 0;
  /** The explicit messageId of this turn's user message; undefined for
   * echo/anonymous turns (indistinguishable continuations). */
  let turnUserIdentity: string | undefined;
  /** One diagnostic row per distinct variant per user turn. */
  const unsupported = new Map<string, { item: NoticeItem; count: number }>();
  /** Single read/write seam — shared when injected, private otherwise. */
  const budgetUsed = (): number => (budget !== undefined ? budget.current() : imageBudgetUsed);
  const budgetAdd = (delta: number): void => {
    if (budget !== undefined) budget.add(delta);
    else imageBudgetUsed += delta;
  };

  /** What a row counts against the image budget. User-echo previews count identically
   * to agent images: a restored heavy timeline rejects the same echo a live one would. */
  const imageBytesOf = (item: TimelineItem): number =>
    item.type === "image" ? item.size
      : item.type === "user" ? (item.attachments ?? []).reduce((sum, entry) => sum + (entry.preview?.size ?? 0), 0)
        : 0;

  const nextId = (prefix: string) => `${prefix}-${++seq}`;
  const envelope = (op: TimelineOp | SessionMetaOp): Envelope => ({ chatId, rev: ++rev, op });
  const messageKey = (role: NormalizedRole, messageId: string): string => `${role}:${messageId}`;

  /** The single user-turn reset seam (echo, echo claim, replayed
   * user chunk, restore). Never called from settleEcho/closeOpenRuns. */
  function beginUserTurn(): void {
    userTurnSeq += 1;
    unsupported.clear();
  }

  /** The single accept point — stamps identity once, never
   * overwrites an existing value (patches/restores keep the original). */
  const accept = <T extends TimelineItem>(item: T): T => {
    if (typeof item.createdAt !== "number") {
      const at = now();
      item.createdAt = at;
      item.createdAtLabel = formatCreatedAt(at);
    }
    return item;
  };

  let collecting: Envelope[] | undefined;
  function presentItem(item: AgentItem | UserItem | ThoughtItem | CompactionItem): void {
    // A row removed (rewindTo, dropEcho, restore) after being marked dirty
    // has no presentation to emit.
    if (!items.includes(item)) return;
    if (item.type !== "user") item.html = render(item.text);
    const env = envelope({ kind: "patch", id: item.id, patch: { ...item } });
    collecting?.push(env);
    onPresent?.(env);
  }
  function flushPresentation(): Envelope[] {
    if (scheduler === undefined) return [];
    const out: Envelope[] = [];
    collecting = out;
    try { scheduler.flush(); } finally { collecting = undefined; }
    return out;
  }

  /** Settle the open thought once; mutate before the caller emits the patch.
   * `endedAt` is the only done signal. */
  function finalizeThoughtRun(): Envelope | null {
    const thought = openThought;
    openThought = null;
    if (thought === null || thought.endedAt !== undefined || !items.includes(thought)) return null;
    thought.endedAt = now();
    return envelope({ kind: "patch", id: thought.id, patch: { ...thought } });
  }
  /** Text of this identity now goes to this row. */
  function openRun(identity: Identity, item: AgentItem | UserItem | ThoughtItem): void {
    active = { type: "text", identity, item };
    if (item.type === "thought" && item.endedAt === undefined) openThought = item;
  }

  const append = (item: TimelineItem) => {
    accept(item);
    items.push(item);
    return envelope({ kind: "append", item });
  };

  const boundary = () => {
    // Pending streamed patches first, so the last text patch precedes finalization.
    flushPresentation();
    const finalized = finalizeThoughtRun();
    if (finalized !== null) onPresent?.(finalized);
    active = { type: "closed" };
  };
  /** A row that is not the agent's own next step: a message of the user, or a
   * host row. The agent still thinks, so the open thought stays open. */
  const boundaryKeepingThought = (): void => {
    flushPresentation();
    if (active.type === "text" && active.item !== openThought) active = { type: "closed" };
  };
  /** Metadata updates cut only an anonymous text run; an
   * explicit messageId keeps its identity (and its open run) across them. */
  const boundaryAnonymous = (): void => {
    if (active.type === "text" && active.identity.type === "anonymous") boundary();
  };
  /** The unclaimed local echo of the current prompt, if any. */
  let echoItem: UserItem | null = null;
  /** v2: the echo's agent-owned identity once known (whichever arrives first,
   * a user message update or the prompt response). */
  let echoIdentity: string | null = null;
  /** v2: whether content has already been applied for `echoIdentity`, so the
   * first chunk replaces the local text and later chunks append. */
  let echoChunkSeen = false;
  /** v2-only binding: v1's echo claim window and row behavior stay untouched. */
  let echoBindsById = false;
  const hostAppend = (item: TimelineItem): TimelineOp | null => {
    // Only an id tells later text of the same thought from a new one.
    if (openThought?.messageId !== undefined) boundaryKeepingThought();
    else boundary();
    accept(item);
    items.push(item);
    return { kind: "append", item };
  };
  const hostAppendEnvelope = (item: TimelineItem): Envelope => envelope(hostAppend(item) as TimelineOp);

  function createMessageItem(role: NormalizedRole, text: string, messageId?: string): AgentItem | UserItem | ThoughtItem {
    const id = nextId(role === "agent" ? "agent" : role === "user" ? "user" : "thought");
    const identity = messageId !== undefined ? { messageId } : {};
    if (role === "agent") {
      return { type: "agent", id, text, html: render(text), ...identity };
    }
    if (role === "user") return { type: "user", id, text, ...identity };
    return { type: "thought", id, text, html: render(text), ...identity };
  }

  /** True when an already shown image row came from exactly this block. */
  function imageRowMatchesBlock(row: ImageItem, block: NormalizedContentBlock): boolean {
    if (typeof block.data !== "string" || block.data.length === 0) return false;
    const comma = row.src.indexOf(",");
    if (!row.src.startsWith("data:") || comma < 0 || !row.src.slice(0, comma).endsWith(";base64")) return false;
    const mime = row.src.slice("data:".length, comma - ";base64".length);
    const declaredRaw = block.mimeType;
    const declared = typeof declaredRaw === "string" ? declaredRaw.replace(/[\r\n\t]/g, " ").slice(0, 64) : "";
    if (declared.length > 0 && canonicalMime(declared) !== mime) return false;
    return row.src.slice(comma + 1) === block.data;
  }

  /** Absent IDs cannot distinguish adjacent same-kind messages; use content/turn boundaries, not text or timing guesses.
   *  v2 (`v2Semantics`) keys every chunk by (role, messageId) instead, so
   *  interleaved entities keep their first-seen position and merge in place. */
  function applyMessageChunk(chunk: NormalizedMessageChunk): Envelope | null {
    const kind = chunk.role;
    const block = chunk.append;
    if (block.type !== "text") {
      if (typeof block.type !== "string" || block.type.trim() === "") return null;
      boundary();
      const owner = chunk.messageId !== undefined ? { messageId: chunk.messageId, messageRole: kind } : {};
      const appendOwned = (item: ImageItem | PlaceholderItem): Envelope => {
        if (chunk.messageId !== undefined) bindMessageRow(kind, chunk.messageId, item);
        return append(item);
      };
      if (block.type === "image") {
        // Agent image blocks cross the trust boundary —
        // validate host-side; rejects become labeled rows, never silent drops.
        const verdict = validateImageBlock(block, { usedBytes: budgetUsed() });
        if ("accept" in verdict) {
          budgetAdd(verdict.accept.size);
          return appendOwned({ type: "image", id: nextId("img"), ...verdict.accept, ...owner });
        }
        return appendOwned({ type: "placeholder", id: nextId("ph"), reason: verdict.reject.reason, label: verdict.reject.label, ...owner });
      }
      // Non-text content blocks become labeled placeholder rows — never dropped.
      return appendOwned({ type: "placeholder", id: nextId("ph"), label: placeholderLabel(block.type), ...owner });
    }
    if (typeof block.text !== "string") return null;
    const chunkText = block.text;
    const identity: Identity = chunk.messageId !== undefined
      ? { type: "explicit", value: chunk.messageId } : { type: "anonymous" };
    if (kind === "user" && echoItem !== null) {
      // The agent re-streams the sent prompt — claim the local echo row
      // (first chunk replaces, continuation chunks merge via `active`).
      const item = echoItem;
      echoItem = null;
      beginUserTurn();
      turnUserIdentity = identity.type === "explicit" ? identity.value : undefined;
      if (echoBindsById) boundaryKeepingThought();
      else boundary();
      item.text = chunkText;
      echoChunkSeen = true;
      if (identity.type === "explicit") {
        if (echoBindsById) echoIdentity = messageKey(kind, identity.value);
        item.messageId = identity.value;
        bindMessageRow(kind, identity.value, item);
      }
      active = { type: "text", identity, item };
      return envelope({ kind: "patch", id: item.id, patch: { ...item } });
    }
    if (echoBindsById && kind === "user" && identity.type === "explicit" && echoIdentity === messageKey(kind, identity.value)) {
      // A chunk for the echo after its claim window/run changed (v2 keeps the
      // identity for the whole message, not only while it is the active run).
      const item = messages.get(echoIdentity);
      if (item !== undefined && item.type === "user") {
        if (echoChunkSeen) item.text += chunkText;
        else { item.text = chunkText; echoChunkSeen = true; }
        active = { type: "text", identity, item };
        if (scheduler !== undefined) {
          scheduler.markDirty(item.id, () => presentItem(item));
          deferredApply = true;
          return null;
        }
        return envelope({ kind: "patch", id: item.id, patch: { ...item } });
      }
    }
    if (chunk.keyed === true && identity.type === "explicit") {
      const key = messageKey(kind, identity.value);
      const existing = messages.get(key);
      if (existing !== undefined && existing.type === kind) {
        existing.text += chunkText;
        if (scheduler !== undefined) {
          scheduler.markDirty(existing.id, () => presentItem(existing));
          deferredApply = true;
          return null;
        }
        if (existing.type === "agent" || existing.type === "thought") {
          existing.html = render(existing.text);
        }
        return envelope({ kind: "patch", id: existing.id, patch: { ...existing } });
      }
      // A chunk for an unseen id creates the entity with its defaults and
      // fixes its timeline position here (protocol: never drop it).
      if (kind === "user" && turnUserIdentity !== identity.value) {
        beginUserTurn();
        turnUserIdentity = identity.value;
      }
      // A new row ends the open run (thought `endedAt`), as on v1. Patching an
      // earlier entity leaves the open run alone.
      if (kind === "user") boundaryKeepingThought();
      else boundary();
      const item = createMessageItem(kind, chunkText, identity.value);
      bindMessageRow(kind, identity.value, item);
      if (item.type === "thought") openRun(identity, item);
      return append(item);
    }
    const sameIdentity = active.type === "text" && active.identity.type === identity.type &&
      (active.identity.type === "anonymous" || (identity.type === "explicit" && active.identity.value === identity.value));
    if (active.type === "text" && active.item.type === kind && sameIdentity) {
      const existing = active.item;
      existing.text += chunkText;
      // Authoritative text mutates now; presentation coalesces before
      // the Markdown computation and patch emission.
      if (scheduler !== undefined) {
        scheduler.markDirty(existing.id, () => presentItem(existing));
        deferredApply = true;
        return null;
      }
      if (existing.type === "agent" || existing.type === "thought") existing.html = render(existing.text);
      return envelope({ kind: "patch", id: existing.id, patch: { ...existing } });
    }
    // A new run starts: flush queued text first, then settle the previous
    // run so its last text patch precedes the finalization patch.
    flushPresentation();
    const finalized = finalizeThoughtRun();
    if (finalized !== null) onPresent?.(finalized);
    if (kind === "user") {
      // Only an actual turn start resets the plan identity. A continuation
      // of the same explicit message keeps the turn across a plan/tool boundary;
      // anonymous chunks remain indistinguishable, so every new run resets.
      if (identity.type === "anonymous") {
        beginUserTurn();
        turnUserIdentity = undefined;
      } else if (turnUserIdentity !== identity.value) {
        beginUserTurn();
        turnUserIdentity = identity.value;
      }
    }
    const identityField = identity.type === "explicit" ? { messageId: identity.value } : {};
    const item =
      kind === "agent"
        ? { type: "agent" as const, id: nextId("agent"), text: chunkText, html: render(chunkText), ...identityField }
        : kind === "user"
          ? { type: "user" as const, id: nextId("user"), text: chunkText, ...identityField }
          : { type: "thought" as const, id: nextId("thought"), text: chunkText, html: render(chunkText), ...identityField };
    openRun(identity, item);
    if (identity.type === "explicit") bindMessageRow(kind, identity.value, item);
    return append(item);
  }

  /** Text a v2 whole-message upsert carries, for the echo row. */
  function echoTextOf(blocks: readonly NormalizedContentBlock[]): string {
    let text = "";
    for (const block of blocks) {
      if (block.type === "text" && typeof block.text === "string") text += block.text;
    }
    return text;
  }

  /** v2 whole-message upsert: V4 only reconciles the submitted prompt's echo
   * (V5 owns every other message row). The update may precede or follow the
   * prompt response; the identity decides, never the content. */
  function applyMessageEcho(update: NormalizedMessage): Envelope | null {
    if (!echoBindsById || update.role !== "user" || update.messageId === undefined) return null;
    const key = messageKey("user", update.messageId);
    let item: UserItem | undefined;
    if (echoItem !== null && echoIdentity === null) {
      // Arrived before the response: this user message is the insertion.
      item = echoItem;
      echoItem = null;
      echoIdentity = key;
      echoChunkSeen = false;
      item.messageId = update.messageId;
      bindMessageRow("user", update.messageId, item);
    } else if (echoIdentity === key) {
      const existing = messages.get(key);
      item = existing !== undefined && existing.type === "user" ? existing : undefined;
    }
    if (item === undefined) return null;
    if (update.content.kind !== "set" && update.content.kind !== "clear") return null;
    flushPresentation();
    item.text = update.content.kind === "set" ? echoTextOf(update.content.value) : "";
    echoChunkSeen = true;
    boundaryKeepingThought();
    return envelope({ kind: "patch", id: item.id, patch: { ...item } });
  }

  /** v2 whole-message upsert (V5): replaces or clears the keyed entity's rows
   * in place. Images become image rows (or labelled reject rows), other
   * non-text blocks become placeholder rows, and text blocks share one text
   * row; unchanged rows are reused with their ids. */
  function applyMessageUpsert(update: NormalizedMessage): Envelope | null {
    const echo = applyMessageEcho(update);
    if (echo !== null) return echo;
    if (update.content.kind === "keep") return null;
    const key = messageKey(update.role, update.messageId);
    const existingText = messages.get(key);
    if (existingText !== undefined && existingText.type !== update.role) return null;
    const existingRows = [...(messageRows.get(key) ?? [])];
    if (existingText !== undefined && !existingRows.includes(existingText)) existingRows.push(existingText);

    type TextSlot = { kind: "text" };
    type ImageSlot = { kind: "image"; block: NormalizedContentBlock };
    type PlaceholderSlot = { kind: "placeholder"; label: string };
    type Slot = TextSlot | ImageSlot | PlaceholderSlot;
    type SlotResult =
      | { kind: "reuseText" }
      | { kind: "newText" }
      | { kind: "reuseRow"; row: ImageItem | PlaceholderItem }
      | { kind: "newImage"; accept: ImageBlockVerdictAccept["accept"] }
      | { kind: "newPlaceholder"; label: string; reason?: string };

    const slots: Slot[] = [];
    let targetText = "";
    if (update.content.kind === "clear") {
      slots.push({ kind: "text" });
    } else {
      let textSlot: TextSlot | undefined;
      for (const block of update.content.value) {
        if (block.type === "text") {
          if (typeof block.text !== "string") continue;
          targetText += block.text;
          if (textSlot === undefined) {
            textSlot = { kind: "text" };
            slots.push(textSlot);
          }
          continue;
        }
        if (block.type === "image") {
          slots.push({ kind: "image", block });
        } else if (typeof block.type === "string" && block.type.trim() !== "") {
          slots.push({ kind: "placeholder", label: placeholderLabel(block.type) });
        }
      }
    }
    // Without content the message still takes its place, so later chunks append here.
    if (slots.length === 0 && existingRows.length === 0) slots.push({ kind: "text" });
    const owner = { messageId: update.messageId, messageRole: update.role };

    const existingImages = existingRows.filter((row): row is ImageItem => row.type === "image");
    const usedImages = new Set<ImageItem>();
    const matchedImages = new Map<ImageSlot, ImageItem>();
    for (const slot of slots) {
      if (slot.kind !== "image") continue;
      const match = existingImages.find((row) => !usedImages.has(row) && imageRowMatchesBlock(row, slot.block));
      if (match !== undefined) {
        usedImages.add(match);
        matchedImages.set(slot, match);
      }
    }
    let refund = 0;
    for (const row of existingImages) if (!usedImages.has(row)) refund += row.size;
    if (refund !== 0) budgetAdd(-refund);
    const imageVerdicts = new Map<ImageSlot, ReturnType<typeof validateImageBlock>>();
    for (const slot of slots) {
      if (slot.kind !== "image" || matchedImages.has(slot)) continue;
      const verdict = validateImageBlock(slot.block, { usedBytes: budgetUsed() });
      if ("accept" in verdict) budgetAdd(verdict.accept.size);
      imageVerdicts.set(slot, verdict);
    }

    const existingPlaceholders = existingRows.filter((row): row is PlaceholderItem => row.type === "placeholder");
    const usedPlaceholders = new Set<PlaceholderItem>();
    const placeholderKey = (label: string, reason: string | undefined): string => `${label}\u0000${reason ?? ""}`;
    const matchPlaceholder = (label: string, reason: string | undefined): PlaceholderItem | undefined => {
      const wanted = placeholderKey(label, reason);
      const found = existingPlaceholders.find((row) =>
        !usedPlaceholders.has(row) && placeholderKey(row.label, row.reason) === wanted);
      if (found !== undefined) usedPlaceholders.add(found);
      return found;
    };
    const results = new Map<Slot, SlotResult>();
    for (const slot of slots) {
      if (slot.kind === "text") {
        results.set(slot, existingText !== undefined ? { kind: "reuseText" } : { kind: "newText" });
        continue;
      }
      if (slot.kind === "image") {
        const matched = matchedImages.get(slot);
        if (matched !== undefined) {
          results.set(slot, { kind: "reuseRow", row: matched });
          continue;
        }
        const verdict = imageVerdicts.get(slot)!;
        if ("accept" in verdict) {
          results.set(slot, { kind: "newImage", accept: verdict.accept });
          continue;
        }
        const match = matchPlaceholder(verdict.reject.label, verdict.reject.reason);
        results.set(slot, match !== undefined
          ? { kind: "reuseRow", row: match }
          : { kind: "newPlaceholder", label: verdict.reject.label, reason: verdict.reject.reason });
        continue;
      }
      const match = matchPlaceholder(slot.label, undefined);
      results.set(slot, match !== undefined
        ? { kind: "reuseRow", row: match }
        : { kind: "newPlaceholder", label: slot.label });
    }

    const removed = new Set<TimelineItem>();
    for (const row of existingImages) if (!usedImages.has(row)) removed.add(row);
    for (const row of existingPlaceholders) if (!usedPlaceholders.has(row)) removed.add(row);
    const removedRows = existingRows.filter((row) => removed.has(row));
    const textChanged = existingText !== undefined && existingText.text !== targetText;
    const newRowsNeeded = [...results.values()].some(
      (result) => result.kind === "newText" || result.kind === "newImage" || result.kind === "newPlaceholder",
    );
    if (!textChanged && !newRowsNeeded && removedRows.length === 0) return null;

    let pending: Envelope | null = null;
    const flushPending = (): void => {
      if (pending !== null) {
        onPresent?.(pending);
        pending = null;
      }
    };
    const pushOp = (op: TimelineOp): void => {
      flushPending();
      pending = envelope(op);
    };
    const beforeNewRow = (): void => {
      flushPending();
      if (update.role === "user") boundaryKeepingThought();
      else boundary();
    };
    const syncKeyRows = (): void => {
      const rowsFor = items.filter((item) => {
        const ref = messageRefOf(item);
        return ref !== undefined && messageKey(ref.role, ref.messageId) === key;
      });
      if (rowsFor.length === 0) {
        messageRows.delete(key);
        messages.delete(key);
        return;
      }
      messageRows.set(key, rowsFor);
      const last = lastMessageRowOf(rowsFor);
      if (last !== undefined) messages.set(key, last);
      else messages.delete(key);
    };

    flushPresentation();
    if (textChanged && existingText !== undefined) {
      existingText.text = targetText;
      if (existingText.type === "agent" || existingText.type === "thought") {
        existingText.html = render(existingText.text);
      }
      pushOp({ kind: "patch", id: existingText.id, patch: { ...existingText } });
    }
    if (removedRows.length > 0) {
      for (const row of removedRows) {
        const index = items.indexOf(row);
        if (index >= 0) items.splice(index, 1);
      }
      syncKeyRows();
      for (const row of removedRows) pushOp({ kind: "remove", id: row.id });
    }
    for (const slot of slots) {
      const result = results.get(slot)!;
      if (result.kind === "reuseText" || result.kind === "reuseRow") continue;
      if (result.kind === "newText") {
        if (update.role === "user" && turnUserIdentity !== update.messageId) {
          beginUserTurn();
          turnUserIdentity = update.messageId;
        }
        beforeNewRow();
        const item = createMessageItem(update.role, targetText, update.messageId);
        accept(item);
        items.push(item);
        syncKeyRows();
        if (item.type === "thought") {
          openRun({ type: "explicit", value: update.messageId }, item);
        }
        pushOp({ kind: "append", item });
      } else if (result.kind === "newImage") {
        beforeNewRow();
        const item: ImageItem = { type: "image", id: nextId("img"), ...result.accept, ...owner };
        accept(item);
        items.push(item);
        syncKeyRows();
        pushOp({ kind: "append", item });
      } else {
        beforeNewRow();
        const item: PlaceholderItem = {
          type: "placeholder",
          id: nextId("ph"),
          ...(result.reason !== undefined ? { reason: result.reason } : {}),
          label: result.label,
          ...owner,
        };
        accept(item);
        items.push(item);
        syncKeyRows();
        pushOp({ kind: "append", item });
      }
    }
    return pending;
  }

  /** Tri-state raw detail: `clear` removes the field (v2 null); on creation a
   * non-truncated value omits the flag key exactly as the old spread did. */
  function applyRawDetail(
    item: ToolItem,
    patch: Patch<unknown>,
    keys: { text: "rawInput" | "rawOutput"; html: "rawInputHtml" | "rawOutputHtml"; truncated: "rawInputTruncated" | "rawOutputTruncated" },
    creating: boolean,
  ): void {
    if (patch.kind === "clear") {
      delete item[keys.text];
      delete item[keys.html];
      delete item[keys.truncated];
      return;
    }
    if (patch.kind !== "set") return;
    const parsed = parseRawDetail(patch.value);
    if (parsed === undefined) return;
    item[keys.text] = parsed.text;
    item[keys.html] = parsed.html;
    if (!creating || parsed.truncated) item[keys.truncated] = parsed.truncated || undefined;
  }

  function terminalEntry(terminalId: string): TerminalEntry {
    let entry = terminals.get(terminalId);
    if (entry === undefined) {
      entry = {
        transcript: createTerminalTranscript(log),
        cancelAdvertised: false,
      };
      terminals.set(terminalId, entry);
    }
    return entry;
  }

  function terminalStatusLabel(entry: TerminalEntry): string {
    const exit = entry.transcript.exitStatus();
    if (exit === undefined) return "Running";
    const signal = exit.signal ?? null;
    if (signal !== null) return `Exited with signal ${signal}`;
    const code = exit.exitCode ?? null;
    return code !== null ? `Exited with code ${code}` : "Exited";
  }

  /** Host-computed terminal block for one held entity. */
  function terminalView(entry: TerminalEntry, terminalId: string): ToolTerminalView {
    const exit = entry.transcript.exitStatus();
    const code = exit?.exitCode ?? null;
    const signal = exit?.signal ?? null;
    return {
      terminalId,
      ...(entry.command !== undefined ? { command: entry.command } : {}),
      ...(entry.cwd !== undefined ? { cwd: entry.cwd } : {}),
      text: entry.transcript.text(),
      truncated: entry.transcript.truncated(),
      status: exit === undefined ? "running" : "exited",
      statusLabel: terminalStatusLabel(entry),
      ...(code !== null ? { exitCode: code } : {}),
      ...(signal !== null ? { signal } : {}),
      // The protocol says to stop advertising once exited; an exited terminal
      // is never cancellable anyway (the agent answers -32602).
      canCancel: entry.cancelAdvertised && exit === undefined,
    };
  }

  /** Rebuild the row's terminal views from the held entities and recompute the
   *  tool-call control from its own advertised marker + current status. */
  function syncTerminals(item: ToolItem): void {
    const views: ToolTerminalView[] = [];
    for (const terminalId of item.terminalRefs ?? []) {
      const entry = terminals.get(terminalId);
      if (entry !== undefined) {
        views.push(terminalView(entry, terminalId));
      } else {
        // The entity can be absent after restore() clears the terminal map;
        // the row keeps its last rendered view until its reference changes.
        const retained = item.terminals?.find((view) => view.terminalId === terminalId);
        if (retained !== undefined) views.push(retained);
      }
    }
    if (views.length > 0) item.terminals = views;
    else delete item.terminals;
    const effective = item.cancelAdvertised === true && isLiveToolStatus(item.status);
    if (effective) item.canCancel = true;
    else delete item.canCancel;
  }

  /** Patch every row that references this terminal; the last envelope is
   *  returned and the earlier ones go through the presentation seam in order. */
  function refreshTerminalRows(terminalId: string): Envelope | null {
    const out: Envelope[] = [];
    for (const item of items) {
      if (item.type !== "tool") continue;
      if (!(item.terminalRefs ?? []).includes(terminalId)) continue;
      syncTerminals(item);
      out.push(envelope({ kind: "patch", id: item.id, patch: { ...item } }));
    }
    if (out.length === 0) return null;
    for (const extra of out.slice(0, -1)) onPresent?.(extra);
    return out[out.length - 1]!;
  }

  /** Apply a normalized tool upsert to an existing or fresh row. Cleared
   * fields fall back to the creation vocabulary (v2 only; v1 never clears). */
  function applyToolFields(item: ToolItem, fields: NormalizedToolFields, creating: boolean, v2Semantics: boolean): void {
    if (fields.status.kind === "set") {
      item.status = toolStatus(fields.status.value);
      agentToolStatus.set(item.toolCallId, fields.status.value);
    } else if (fields.status.kind === "clear") {
      item.status = "running";
      agentToolStatus.delete(item.toolCallId);
    }
    if (fields.title.kind === "set") item.title = fields.title.value;
    else if (fields.title.kind === "clear") item.title = "";
    if (fields.kind.kind === "set") item.kind = fields.kind.value;
    else if (fields.kind.kind === "clear") item.kind = "other";
    if (fields.content.kind === "set") {
      // Concrete value (single block or array, including []) replaces the content snapshot.
      const parsed = toolContent(fields.content.value, v2Semantics);
      item.content = parsed.text;
      item.html = render(item.content);
      // v1 byte identity: a created row lists diffs before blocks and omits
      // empty ones; a patch assigns blocks first.
      if (creating) {
        if (parsed.diffs.length > 0) item.diffs = parsed.diffs;
        if (parsed.blocks.length > 0) item.blocks = parsed.blocks;
      } else {
        item.blocks = parsed.blocks;
        item.diffs = parsed.diffs;
      }
      if (v2Semantics) {
        if (parsed.terminalRefs.length > 0) item.terminalRefs = parsed.terminalRefs;
        else delete item.terminalRefs;
      }
    } else if (fields.content.kind === "clear") {
      item.content = "";
      item.html = render("");
      item.blocks = [];
      item.diffs = [];
      delete item.terminalRefs;
    }
    if (fields.locations.kind === "set") {
      const locations = parseLocations(fields.locations.value);
      if (locations !== undefined) item.locations = locations;
      // Creation kept the old `parseLocations(...) ?? []` fallback.
      else if (creating) item.locations = [];
    } else if (fields.locations.kind === "clear") {
      delete item.locations;
    }
    applyRawDetail(item, fields.rawInput, { text: "rawInput", html: "rawInputHtml", truncated: "rawInputTruncated" }, creating);
    applyRawDetail(item, fields.rawOutput, { text: "rawOutput", html: "rawOutputHtml", truncated: "rawOutputTruncated" }, creating);
    if (fields.capabilities !== undefined) {
      if (fields.capabilities.kind === "set" && fields.capabilities.value.cancel) item.cancelAdvertised = true;
      else delete item.cancelAdvertised;
    }
    if (v2Semantics) syncTerminals(item);
    linkSessions(item);
  }

  /** Name the sessions this call refers to; true when that changed the row. A
   *  session that is gone keeps its last name and link. */
  function linkSessions(item: ToolItem): boolean {
    let changed = false;
    const blocks = item.blocks?.map((block): ToolBlockView => {
      if (block.kind !== "session") return block;
      sessionTools.add(item.toolCallId);
      const link = opts?.sessionTarget?.(block.sessionId);
      if (link === undefined || (block.open !== undefined && block.label === link.label && block.open.childId === link.childId)) return block;
      changed = true;
      return { ...block, label: link.label, open: link.childId === undefined ? {} : { childId: link.childId } };
    });
    if (changed) item.blocks = blocks;
    return changed;
  }

  function cancelTargetOf(toolRowId: string): { terminalId: string } | { toolCallId: string } | undefined {
    const item = items.find((candidate): candidate is ToolItem =>
      candidate.type === "tool" && candidate.id === toolRowId);
    if (item === undefined) return undefined;
    const terminal = item.terminals?.find((view) => view.canCancel);
    if (terminal !== undefined) return { terminalId: terminal.terminalId };
    return item.canCancel === true && isLiveToolStatus(item.status)
      ? { toolCallId: item.toolCallId }
      : undefined;
  }

  function applyTool(update: NormalizedTool): Envelope | null {
    // Remaining event-model differences, not wire shapes: terminal content,
    // refs and sync, keyed chunks, message upserts and tool
    // upserts still branch on this flag.
    const v2Semantics = update.upsert === true;
    const existing = byToolCallId.get(update.toolCallId);
    if (existing !== undefined) {
      // v1's duplicate `tool_call` stays a no-op. A v2 upsert always
      // patches an existing id.
      if (update.create && update.upsert !== true) return null;
      applyToolFields(existing, update.fields, false, v2Semantics);
      return envelope({ kind: "patch", id: existing.id, patch: { ...existing } });
    }
    // v1: only tool_call creates; a stray update never produced a row.
    if (!update.create) return null;
    const item: ToolItem = {
      type: "tool", id: nextId("tool"), toolCallId: update.toolCallId,
      title: "", kind: "other", status: "running", content: "", html: "",
    };
    applyToolFields(item, update.fields, true, v2Semantics);
    // A row created without content still renders its empty snapshot.
    if (update.fields.content.kind !== "set") item.html = render(item.content);
    byToolCallId.set(update.toolCallId, item);
    return append(item);
  }

  /** v2 `tool_call_content_chunk`: append one item to the tool's content.
   *  A later upsert carrying `content` still replaces everything. */
  function applyToolContentChunk(update: NormalizedToolContentChunk): Envelope | null {
    boundary();
    const existing = byToolCallId.get(update.toolCallId);
    if (existing === undefined) {
      // The protocol creates an unseen tool call with its defaults first.
      const item: ToolItem = {
        type: "tool", id: nextId("tool"), toolCallId: update.toolCallId,
        title: "", kind: "other", status: "running", content: "", html: "",
      };
      const out: ToolContentAccumulator = { text: "", blocks: [], diffs: [], terminalRefs: [] };
      accumulateToolContent(out, update.append, true);
      item.content = capToolText(out.text);
      item.html = render(item.content);
      if (out.blocks.length > 0) item.blocks = out.blocks;
      if (out.diffs.length > 0) item.diffs = out.diffs;
      if (out.terminalRefs.length > 0) item.terminalRefs = out.terminalRefs;
      syncTerminals(item);
      linkSessions(item);
      byToolCallId.set(update.toolCallId, item);
      return append(item);
    }
    const out: ToolContentAccumulator = {
      text: existing.content,
      blocks: [...(existing.blocks ?? [])],
      diffs: [...(existing.diffs ?? [])],
      terminalRefs: [...(existing.terminalRefs ?? [])],
    };
    accumulateToolContent(out, update.append, true);
    existing.content = capToolText(out.text);
    existing.html = render(existing.content);
    existing.blocks = out.blocks;
    existing.diffs = out.diffs;
    if (out.terminalRefs.length > 0) existing.terminalRefs = out.terminalRefs;
    syncTerminals(existing);
    linkSessions(existing);
    return envelope({ kind: "patch", id: existing.id, patch: { ...existing } });
  }

  /** v2 `terminal_update`: an upsert keyed by `terminalId` with the same
   *  tri-state fields as a tool call; `output` is a byte snapshot. The
   *  terminal itself is not a row — rows that reference it are patched. */
  function applyTerminal(update: { terminalId: string; fields: NormalizedTerminalFields }): Envelope | null {
    // No boundary(): terminal output is out of band and must not end the
    // agent's open message or thought run.
    flushPresentation();
    const entry = terminalEntry(update.terminalId);
    const { fields } = update;
    if (fields.command.kind === "set") entry.command = fields.command.value;
    else if (fields.command.kind === "clear") delete entry.command;
    if (fields.cwd.kind === "set") entry.cwd = fields.cwd.value;
    else if (fields.cwd.kind === "clear") delete entry.cwd;
    if (fields.output.kind === "set") entry.transcript.replaceBase64(fields.output.value);
    else if (fields.output.kind === "clear") entry.transcript.replaceBase64("");
    if (fields.exitStatus.kind === "set") entry.transcript.setExitStatus(fields.exitStatus.value);
    else if (fields.exitStatus.kind === "clear") entry.transcript.setExitStatus(undefined);
    if (fields.capabilities !== undefined) {
      entry.cancelAdvertised = fields.capabilities.kind === "set" && fields.capabilities.value.cancel;
    }
    return refreshTerminalRows(update.terminalId);
  }

  /** v2 `terminal_output_chunk`: each chunk is decoded separately and appended
   *  in received order (the transcript owns the streaming decoder). */
  function applyTerminalChunk(update: { terminalId: string; data: string }): Envelope | null {
    terminalEntry(update.terminalId).transcript.appendBase64(update.data);
    if (scheduler === undefined) return refreshTerminalRows(update.terminalId);
    // A chatty command coalesces into one row patch per flush.
    scheduler.markDirty(`terminal:${update.terminalId}`, () => {
      const env = refreshTerminalRows(update.terminalId);
      if (env === null) return;
      collecting?.push(env);
      onPresent?.(env);
    });
    deferredApply = true;
    return null;
  }

  /** A plan entity per planId; v1's `v1:<turn>` id reproduces
   * the per-user-turn reset. Each update replaces that plan (items or
   * markdown); an empty item list renders the existing empty label. */
  function applyPlan(plan: NormalizedPlan): Envelope | null {
    const entriesValue = plan.entries.kind === "set" && Array.isArray(plan.entries.value)
      ? plan.entries.value : undefined;
    const markdownValue = plan.markdown.kind === "set" && typeof plan.markdown.value === "string"
      ? plan.markdown.value : undefined;
    // A malformed known payload is a no-op without cutting the open run. A
    // custom/future type still replaces its plan (it just has no rows here).
    if (entriesValue === undefined && markdownValue === undefined && plan.raw === undefined) return null;
    boundary();
    const entries = entriesValue !== undefined ? normalizePlanEntries(entriesValue, log) : [];
    const markdownHtml = markdownValue !== undefined ? render(markdownValue) : undefined;
    // v1 reports one plan per user turn, without an id of its own.
    const planId = plan.planId ?? `v1:${userTurnSeq}`;
    const existing = plans.get(planId);
    if (existing !== undefined) {
      existing.entries = entries;
      if (plan.path !== undefined) existing.path = plan.path;
      else delete existing.path;
      if (markdownHtml !== undefined) {
        existing.markdownHtml = markdownHtml;
        existing.markdown = markdownValue;
      } else {
        delete existing.markdownHtml;
        delete existing.markdown;
      }
      return envelope({ kind: "patch", id: existing.id, patch: { ...existing } });
    }
    const item: PlanItem = {
      type: "plan",
      id: nextId("plan"),
      entries,
      emptyLabel: "No plan items",
      // The agent's own id: a snapshot restore binds later updates to this row.
      ...(plan.planId !== undefined ? { planId } : {}),
      ...(markdownValue !== undefined && markdownHtml !== undefined ? { markdownHtml, markdown: markdownValue } : {}),
      ...(plan.path !== undefined ? { path: plan.path } : {}),
    };
    plans.set(planId, accept(item));
    items.push(item);
    return envelope({ kind: "append", item });
  }

  /** `plan_removed`: withdraw one keyed plan row (the existing remove op). */
  function applyPlanRemoved(planId: string): Envelope | null {
    const existing = plans.get(planId);
    if (existing === undefined) return null;
    flushPresentation();
    plans.delete(planId);
    const index = items.indexOf(existing);
    if (index >= 0) items.splice(index, 1);
    return envelope({ kind: "remove", id: existing.id });
  }

  /** The row takes its place at the first update for its id. */
  function createCompaction(compactionId: string): CompactionItem {
    const status = "in_progress";
    const item: CompactionItem = {
      type: "compaction", id: nextId("compaction"), compactionId,
      status, label: compactionLabel(status), text: "", html: "",
    };
    compactions.set(compactionId, item);
    return item;
  }

  function summaryText(blocks: readonly NormalizedContentBlock[]): string {
    return blocks.map((block) => block.type === "text"
      ? typeof block.text === "string" ? block.text : ""
      : placeholderLabel(block.type)).join("");
  }

  /** Later updates change the row where it is and leave an open text run alone. */
  function applyCompaction(update: NormalizedCompaction): Envelope {
    const existing = compactions.get(update.compactionId);
    if (existing === undefined) boundary();
    else flushPresentation();
    const item = existing ?? createCompaction(update.compactionId);
    if (update.status.kind !== "keep") {
      item.status = update.status.kind === "set" ? update.status.value : "in_progress";
      item.label = compactionLabel(item.status);
    }
    if (update.summary.kind !== "keep") {
      item.text = update.summary.kind === "set" ? summaryText(update.summary.value) : "";
      item.html = item.text === "" ? "" : render(item.text);
    }
    if (update.error.kind === "set") item.error = update.error.value;
    else if (update.error.kind === "clear") delete item.error;
    return existing === undefined ? append(item) : envelope({ kind: "patch", id: item.id, patch: { ...item } });
  }

  function applyCompactionChunk(compactionId: string, block: NormalizedContentBlock): Envelope | null {
    const existing = compactions.get(compactionId);
    if (existing === undefined) boundary();
    const item = existing ?? createCompaction(compactionId);
    item.text += summaryText([block]);
    if (existing !== undefined && scheduler !== undefined) {
      scheduler.markDirty(item.id, () => presentItem(item));
      deferredApply = true;
      return null;
    }
    item.html = render(item.text);
    return existing === undefined ? append(item) : envelope({ kind: "patch", id: item.id, patch: { ...item } });
  }

  function cancelCompactions(): Envelope[] {
    return [...compactions.values()]
      .filter((item) => item.status === "in_progress")
      .map(({ compactionId }) => applyCompaction({
        kind: "compaction", compactionId, status: { kind: "set", value: "cancelled" }, summary: { kind: "keep" }, error: { kind: "keep" },
      }));
  }

  /** Unknown variants are logged and never settle anything — only the prompt
   * response settles a turn (prohibition). The full boundary closes ANY open
   * run so visual order equals arrival order. */
  function applyUnknown(variant: string): Envelope {
    log.warn(`[timeline] unhandled sessionUpdate variant: ${variant}`);
    boundary();
    const seen = unsupported.get(variant);
    if (seen !== undefined) {
      seen.count += 1;
      seen.item.text = `Unsupported update: ${variant} (×${seen.count})`;
      return envelope({ kind: "patch", id: seen.item.id, patch: { ...seen.item } });
    }
    const item: NoticeItem = {
      type: "notice",
      id: nextId("unsupported"),
      text: `Unsupported update: ${variant}`,
      tone: "warning",
    };
    accept(item);
    items.push(item);
    unsupported.set(variant, { item, count: 1 });
    return envelope({ kind: "append", item });
  }

  function applyUpdate(update: NormalizedUpdate): Envelope | null {
    switch (update.kind) {
      case "messageChunk":
        return applyMessageChunk(update);
      case "message":
        return applyMessageUpsert(update);
      case "tool":
        boundary();
        return applyTool(update);
      case "toolContentChunk":
        return applyToolContentChunk(update);
      case "terminal":
        return applyTerminal(update);
      case "terminalChunk":
        return applyTerminalChunk(update);
      case "plan":
        return applyPlan(update.plan);
      case "planRemoved":
        return applyPlanRemoved(update.planId);
      case "compaction":
        return applyCompaction(update);
      case "compactionChunk":
        return applyCompactionChunk(update.compactionId, update.append);
      // Usage is per-chat metadata on the aggregate — the
      // envelope shares the single rev space but never becomes a snapshot row.
      // Options/commands are per-chat aggregate metadata —
      // meta-op envelopes intercepted at the aggregate
      // boundary, never snapshot rows.
      case "commands":
        boundaryAnonymous();
        if (update.commands.kind !== "set") return null;
        flushPresentation();
        return envelope({ kind: "commands", commands: update.commands.value });
      case "options":
        return applyOptions(update);
      case "usage":
        boundaryAnonymous();
        {
          const usage = usageOp(update);
          if (usage === null) return null;
          flushPresentation();
          return envelope(usage);
        }
      case "sessionInfo":
        return applySessionInfo(update);
      case "unknown":
        return applyUnknown(update.variant);
      // None of these is a timeline row.
      case "notice":
      case "foregroundState":
      case "replayComplete":
      case "subagent":
      case "sessionMessage":
      case "sessionMessageChunk":
      case "cursor":
      case "rewound":
        return null;
    }
  }

  function applyOptions(update: NormalizedOptions): Envelope | null {
    boundaryAnonymous();
    if (update.configOptions.kind === "set") {
      flushPresentation();
      return envelope({ kind: "options", configOptions: update.configOptions.value });
    }
    if (update.currentModeId.kind === "set") {
      flushPresentation();
      return envelope({ kind: "options", currentModeId: update.currentModeId.value });
    }
    return null;
  }

  function applySessionInfo(update: NormalizedSessionInfo): Envelope | null {
    boundaryAnonymous();
    // All fields optional. A concrete non-empty title is renderable;
    // a valid ISO `updatedAt` is the agent's own session
    // activity stamp. Unparseable values are ignored, never guessed.
    // A `clear` (v2 null) needs a meta-op clear form that does not exist yet.
    const title = update.title.kind === "set" && update.title.value.trim().length > 0
      ? update.title.value
      : undefined;
    const updatedAt = update.updatedAt.kind === "set" ? Date.parse(update.updatedAt.value) : Number.NaN;
    const validUpdatedAt = Number.isFinite(updatedAt) ? updatedAt : undefined;
    if (title === undefined && validUpdatedAt === undefined) return null;
    flushPresentation();
    return envelope({
      kind: "meta",
      ...(title !== undefined ? { title } : {}),
      ...(validUpdatedAt !== undefined ? { updatedAt: validUpdatedAt } : {}),
    });
  }

  function rowOfEntity(type: Parameters<TimelineReducer["rowOfEntity"]>[0], id: string): string | undefined {
    switch (type) {
      case "user_message": return messages.get(messageKey("user", id))?.id;
      case "agent_message": return messages.get(messageKey("agent", id))?.id;
      case "agent_thought": return messages.get(messageKey("thought", id))?.id;
      case "tool_call": return byToolCallId.get(id)?.id;
      case "compaction": return compactions.get(id)?.id;
      case "session_message":
        return items.find((item) => item.type === "sessionMessage" && item.messageId === id)?.id;
    }
  }

  return {
    apply(update) {
      deferredApply = false;
      return applyUpdate(update);
    },
    lastApplyDeferred: () => deferredApply,
    boundary,
    flushPresentation,
    invalidatePresentation: () => { scheduler?.invalidate(); },
    restore(source) {
      // Queued presentations reference detached item objects —
      // a rollback drops them instead of flushing stale patches.
      scheduler?.invalidate();
      // Computed BEFORE items is cleared — the old items ARE the
      // prior contribution being refunded.
      const priorContribution = budget !== undefined ? items.reduce((sum, item) => sum + imageBytesOf(item), 0) : 0;
      items.length = 0;
      byToolCallId.clear();
      messages.clear();
      messageRows.clear();
      plans.clear();
      compactions.clear();
      terminals.clear();
      // Recount the budget from the restored items so
      // rollback and snapshot replay land on the same counter by construction.
      // Under a shared budget this is DELTA-corrected — one
      // add(new − old) of THIS reducer's own contribution against the shared
      // total, never a zero (other root-tree reducers' contributions are not
      // this reducer's to reset).
      let recount = 0;
      boundary();
      echoItem = null;
      echoIdentity = null;
      echoChunkSeen = false;
      echoBindsById = false;
      beginUserTurn();
      turnUserIdentity = undefined;
      for (const raw of source) {
        const item = { ...raw };
        items.push(item);
        if (item.type === "tool") {
          byToolCallId.set(item.toolCallId, item);
          linkSessions(item);
        }
        // Keyed entities rebind so a snapshot replay patches the same rows
        // instead of duplicating them.
        if (item.type === "plan" && typeof item.planId === "string") plans.set(item.planId, item);
        if (item.type === "compaction") compactions.set(item.compactionId, item);
        const ref = messageRefOf(item);
        if (ref !== undefined) bindMessageRow(ref.role, ref.messageId, item);
        recount += imageBytesOf(item);
      }
      if (budget !== undefined) budget.add(recount - priorContribution);
      else imageBudgetUsed = recount;
    },
    closeOpenRuns() {
      // Same ordering invariant as boundary(): drain queued text first so the
      // last streamed text patch precedes the finalization patch.
      flushPresentation();
      const patches: Envelope[] = [];
      for (const item of byToolCallId.values()) {
        if (!isLiveToolStatus(item.status) || backgroundTools.has(item.toolCallId)) continue;
        item.status = "done";
        syncTerminals(item);
        patches.push(envelope({ kind: "patch", id: item.id, patch: { ...item } }));
      }
      // A replay that never reported the end is over all the same.
      patches.push(...cancelCompactions());
      // Non-emitting variant: the returned array carries finalization exactly once.
      const finalized = finalizeThoughtRun();
      if (finalized !== null) patches.push(finalized);
      // A settled run must not absorb later chunks into a finalized item.
      active = { type: "closed" };
      return patches;
    },
    cancelCompactions,
    finalizeThought() {
      // Thought-only settle for child idle/historical/dispose paths.
      flushPresentation();
      const finalized = finalizeThoughtRun();
      if (finalized !== null) active = { type: "closed" };
      return finalized;
    },
    hostAppend,
    hostAppendEnvelope,
    echoUser(text, attachments, options) {
      echoBindsById = options?.bindByMessageId === true;
      // A new submission starts unbound: v2 keeps the previous echo's identity
      // past its prompt response, so it must never capture this row.
      echoIdentity = null;
      echoChunkSeen = false;
      beginUserTurn();
      turnUserIdentity = undefined;
      // v2 inserts a message while the agent works; it may go on thinking.
      if (echoBindsById) boundaryKeepingThought();
      else boundary();
      // Image-bearing echo attachments cross the same
      // trust boundary as agent images — validate host-side through the
      // single authority; rejects keep the existing label-only entry.
      const entries = attachments?.map((a): UserEchoAttachment => {
        if (a.image === undefined) return { name: a.name, kind: a.kind };
        const verdict = validateImageBlock(
          { data: a.image.data, mimeType: a.image.mimeType },
          { usedBytes: budgetUsed() },
        );
        if (!("accept" in verdict)) return { name: a.name, kind: a.kind };
        budgetAdd(verdict.accept.size);
        const { src, width, height, size, hash, title } = verdict.accept;
        return { name: a.name, kind: a.kind, preview: { src, width, height, size, hash, alt: a.name, title } };
      });
      const item: UserItem = {
        type: "user",
        id: nextId("user"),
        text,
        ...(entries !== undefined && entries.length > 0 ? { attachments: entries } : {}),
      };
      accept(item);
      echoItem = item;
      items.push(item);
      return { kind: "append", item };
    },
    bindEcho(messageId) {
      if (!echoBindsById) return;
      if (echoItem === null) return;
      if (echoIdentity !== null && echoIdentity !== messageKey("user", messageId)) return;
      echoIdentity = messageKey("user", messageId);
      echoItem.messageId = messageId;
      bindMessageRow("user", messageId, echoItem);
      echoItem = null;
      echoChunkSeen = false;
    },
    dropEcho() {
      const bound = echoIdentity !== null ? messages.get(echoIdentity) : undefined;
      const target = echoItem ?? (bound !== undefined && bound.type === "user" ? bound : null);
      echoItem = null;
      echoIdentity = null;
      echoChunkSeen = false;
      echoBindsById = false;
      if (target === null) return null;
      unbindMessageRow(target);
      // Refund the preview bytes echoUser charged so a failed
      // prompt does not permanently consume live chat image budget.
      for (const entry of target.attachments ?? []) budgetAdd(-(entry.preview?.size ?? 0));
      const idx = items.indexOf(target);
      if (idx >= 0) items.splice(idx, 1);
      flushPresentation();
      return { kind: "remove", id: target.id };
    },
    settleEcho() {
      echoItem = null;
      echoIdentity = null;
      echoChunkSeen = false;
      echoBindsById = false;
    },
    applyDirectedMessage(item) {
      flushPresentation();
      const index = items.findIndex((existing) => existing.type === "sessionMessage" && existing.messageId === item.messageId);
      if (index === -1) {
        accept(item);
        items.push(item);
        return envelope({ kind: "append", item });
      }
      const previous = items[index];
      // A whole-item replacement never erases the accept stamp.
      if (item.createdAt === undefined && previous?.createdAt !== undefined) {
        item.createdAt = previous.createdAt;
        item.createdAtLabel = previous.createdAtLabel;
      }
      items[index] = item;
      return envelope({ kind: "patch", id: item.id, patch: { ...item } });
    },
    markToolsCancelRequested(): Envelope[] {
      flushPresentation();
      const patches: Envelope[] = [];
      for (const item of byToolCallId.values()) {
        if (!isLiveToolStatus(item.status) || backgroundTools.has(item.toolCallId)) continue;
        item.status = "cancel-requested";
        syncTerminals(item);
        patches.push(envelope({ kind: "patch", id: item.id, patch: { ...item } }));
      }
      return patches;
    },
    cancelTargetOf,
    setBackgroundTools(toolCallIds) {
      flushPresentation();
      backgroundTools = new Set(toolCallIds);
      const patches: Envelope[] = [];
      for (const id of backgroundTools) {
        const item = byToolCallId.get(id);
        // A final word from the agent stands, even while it still lists the call.
        const status = toolStatus(agentToolStatus.get(id));
        if (item === undefined || isLiveToolStatus(item.status) || !isLiveToolStatus(status)) continue;
        item.status = status;
        syncTerminals(item);
        patches.push(envelope({ kind: "patch", id: item.id, patch: { ...item } }));
      }
      return patches;
    },
    refreshSessionLinks() {
      const patches: Envelope[] = [];
      for (const id of sessionTools) {
        const item = byToolCallId.get(id);
        if (item === undefined) { sessionTools.delete(id); continue; }
        if (!linkSessions(item)) continue;
        if (patches.length === 0) flushPresentation();
        patches.push(envelope({ kind: "patch", id: item.id, patch: { ...item } }));
      }
      return patches;
    },
    backgroundTool(toolCallId) {
      const item = byToolCallId.get(toolCallId);
      if (item === undefined) return undefined;
      const status = agentToolStatus.get(toolCallId);
      const target = cancelTargetOf(item.id);
      return {
        rowId: item.id,
        title: item.title,
        ...(status !== undefined ? { status } : {}),
        canStop: target !== undefined && "toolCallId" in target,
      };
    },
    backgroundTerminal(terminalId) {
      const entry = terminals.get(terminalId);
      if (entry === undefined) return undefined;
      const rows = items.filter((item): item is ToolItem => item.type === "tool" && (item.terminalRefs ?? []).includes(terminalId));
      const stops = (item: ToolItem): boolean => {
        const target = cancelTargetOf(item.id);
        return target !== undefined && "terminalId" in target && target.terminalId === terminalId;
      };
      const stoppable = rows.find(stops);
      const row = stoppable ?? rows[0];
      return {
        ...(entry.command !== undefined ? { command: entry.command } : {}),
        ...(entry.cwd !== undefined ? { cwd: entry.cwd } : {}),
        statusLabel: terminalStatusLabel(entry),
        ...(row !== undefined ? { rowId: row.id } : {}),
        canStop: stoppable !== undefined,
      };
    },
    rows: () => items,
    firstRowOfEntity(type, id) {
      const role = messageRoleForEntity(type);
      const first = role === undefined ? undefined : messageRows.get(messageKey(role, id))?.[0];
      return first?.id ?? rowOfEntity(type, id);
    },
    lastRowOfEntity(type, id) {
      const role = messageRoleForEntity(type);
      const rows = role === undefined ? undefined : messageRows.get(messageKey(role, id));
      return rows?.[rows.length - 1]?.id ?? rowOfEntity(type, id);
    },
    rowOfEntity,
    setRowActions(rowId, { forkAction, rewind }) {
      const item = items.find((candidate) => candidate.id === rowId);
      if (item === undefined || (item.type !== "user" && item.type !== "agent")) return null;
      if (item.forkAction === forkAction && (item.type === "agent" || item.rewind === rewind)) return null;
      flushPresentation();
      if (forkAction === undefined) delete item.forkAction;
      else item.forkAction = forkAction;
      if (item.type === "user") {
        if (rewind === undefined) delete item.rewind;
        else item.rewind = rewind;
      }
      return { kind: "patch", id: item.id, patch: { ...item } };
    },
    setTurnTime(ms) {
      flushPresentation();
      const last = items[items.length - 1];
      if (last === undefined) return null;
      last.turnMs = ms;
      return { kind: "patch", id: last.id, patch: { ...last } };
    },
    markJoined(rowId) {
      const item = items.find((candidate) => candidate.id === rowId);
      if (item?.type === "user") item.joined = true;
    },
    rewindTo(index) {
      // The agent's keyed plan is session state, not history: it stays until the agent changes it.
      const removed = items.slice(index).filter((item) => item.type !== "plan" || item.planId === undefined);
      if (removed.length === 0) {
        boundary();
        return [];
      }
      const gone = new Set<TimelineItem>(removed);
      const kept = items.filter((item) => !gone.has(item));
      items.length = 0;
      items.push(...kept);
      const forget = <K, V extends TimelineItem>(map: Map<K, V>): void => {
        for (const [key, item] of map) if (gone.has(item)) map.delete(key);
      };
      forget(plans);
      forget(compactions);
      for (const [key, rows] of messageRows) {
        const keptRows = rows.filter((item) => !gone.has(item));
        if (keptRows.length === 0) {
          messageRows.delete(key);
          messages.delete(key);
          continue;
        }
        if (keptRows.length !== rows.length) {
          messageRows.set(key, keptRows);
          const last = lastMessageRowOf(keptRows);
          if (last !== undefined) messages.set(key, last);
          else messages.delete(key);
        }
      }
      const keptTerminals = new Set(kept.flatMap((item) => item.type === "tool" ? item.terminalRefs ?? [] : []));
      let imageBytes = 0;
      for (const item of removed) {
        imageBytes += imageBytesOf(item);
        if (item.type !== "tool") continue;
        byToolCallId.delete(item.toolCallId);
        agentToolStatus.delete(item.toolCallId);
        for (const id of item.terminalRefs ?? []) if (!keptTerminals.has(id)) terminals.delete(id);
      }
      budgetAdd(-imageBytes);
      // The removed prompt must not claim the next one's echo or plan.
      if (echoItem !== null && gone.has(echoItem)) echoItem = null;
      if (echoIdentity !== null && !messages.has(echoIdentity)) echoIdentity = null;
      // Removed rows present nothing; their finalization dies with them.
      if (active.type === "text" && gone.has(active.item)) active = { type: "closed" };
      boundary();
      beginUserTurn();
      turnUserIdentity = undefined;
      // From the end, so every step in between is a shorter version of the chat.
      return removed.reverse().map((item) => ({ kind: "remove", id: item.id }));
    },
    snapshot(): TimelineItem[] {
      // A snapshot always reads current authoritative text with the
      // final host-rendered html — flush queued presentation first.
      flushPresentation();
      return items.map((item) => ({ ...item }));
    },
  };
}
