// Per-child session node — a restricted session state holder
// on the root connection, NOT a second ChatAggregate (no spawn/auth/prompt/
// queue). Owns a createTimelineReducer instance wired with the same render /
// imageIngress / tool-cap path the root uses — parity by construction.
// Identity is host-minted (childId "c1","c2",… + per-root lifetime number for
// the `Subagent N` fallback), never the raw wire sessionId (19-CONTEXT).

import { createTimelineReducer } from "../timeline/reducer.js";
import { createPresentationScheduler, eventLoopPresentationPorts, type PresentationPorts } from "../timeline/presentationScheduler.js";
import type { SessionTarget, TimelineBudget, TimelineItem, TimelineOp, Envelope, UsageInfo } from "../timeline/types.js";
import { resolveUsage } from "../timeline/usage.js";
import { renderMarkdown } from "../timeline/markdown.js";
import { createDirectedMessageStore, type DirectedMessageStore } from "./directedMessages.js";
import type { SessionMessageChunkOps, SessionMessageOps } from "../protocol/subagentWire.js";
import { isAbsoluteDirectory, type DirectoryPatch, type DirectoriesPatch } from "../protocol/subagentWire.js";
import type { NormalizedUpdate } from "../protocol/normalized.js";
import type { Log } from "../util/log.js";
import { isConfirmedCancelled } from "./cancellation.js";
import { diagnosticLogLevel, ignoredModeUpdateLevel, type DirectedDiagnosticKind } from "./diagnostic.js";
import { withCancelPending, type WorkStateView, type WorkStateWithCancel } from "./workState.js";
import type {
  ConfigOptionView,
  SessionOptionsView,
  SlashCommandView,
} from "../domain/acpProjection.js";

export type ChildNodePorts = {
  log: Log;
  /** The owning aggregate's shared root-tree image budget —
   * the same reference the root reducer draws from. */
  budget?: TimelineBudget;
  /** Directed-message diagnostics (host-written text only). */
  diagnostic?(kind: DirectedDiagnosticKind, message: string): void;
  /** The owning root connection's known-participant set. */
  isKnownParticipant?(sessionId: string): boolean;
  /** The owning root connection's roster display-name chain —
   * `Root conversation` for the root session, `displayTitle()` for children. */
  displayNameOf?(sessionId: string): string | undefined;
  /** The session a tool call names, when it is one of this chat's. */
  sessionTarget?(sessionId: string): SessionTarget | undefined;
  /** Child timeline envelope seam — the reducer's own
   * timeline ops with the child's own rev; meta records stay node-local. */
  onOp?(env: { childId: string; rev: number; op: TimelineOp }): void;
  /** When streamed text is rendered; default: once per event-loop turn. A port
   * holds one run, so every node needs its own. */
  presentationPorts?: PresentationPorts;
};

/** Independent read-only usage record — missing is an
 * explicit unreported sentinel, never root-inherited. */
export type ChildUsageRecord =
  | { reported: false }
  | { reported: true; usage: UsageInfo; historical: boolean };

/** Host-owned view-state slots that survive view hiding /
 * recreation — stored on the node, never the webview. */
export type ChildViewState = {
  scrollAnchor?: string | null;
  unreadMarker?: string | null;
  pinnedScroll?: boolean;
  partialElicitationInputs?: Record<string, string>;
};

export type ChildSnapshot = {
  childId: string;
  childSessionId: string;
  rev: number;
  items: TimelineItem[];
  /** True once the owning generation was retired — recorded outcomes
   * stay readable but are labeled historical, never current. */
  historical: boolean;
  /** Node-local pending-cancel flag at capture (additive). */
  cancelPending?: boolean;
  /** Node-local meta at capture (additive) — the per-child
   * analogue of the root's preMeta (title/usage/options) rollback set. */
  usage?: ChildUsageRecord;
  ownTitle?: string;
  associationTitle?: string;
  commands?: SlashCommandView[];
  options?: SessionOptionsView;
  /** Self-reported directories only; inherited ones resolve live. */
  ownDirs?: EffectiveDirs;
  /** The pinned request-only context at capture (additive). */
  requestOnly?: RequestOnlyContext;
};

/** Effective directory context: resolved from the parent chain
 * at each association patch; `undefined` = inherited-and-unreported. */
export type EffectiveDirs = { cwd?: string; additionalDirectories?: string[] };

/** The directory context frozen onto a tool call at receipt. */
type ReceiptContext = Readonly<EffectiveDirs>;

/** The request-only restore context —
 * pinned when a live child-scoped request arrives on still-usable transport
 * for a child whose parent restore failed/was cancelled. Survives rollback;
 * cleared only by the retirement/settle path or a generation+chain
 * reconciliation on a later owned success. */
export type RequestOnlyContext = {
  generation: number;
  rootSessionId: string;
  ancestorChain: string[];
  requestIds: (string | number)[];
};

export type ChildNode = {
  readonly childId: string;
  readonly childSessionId: string;
  readonly lifetime: number;
  /** Ordinary session updates reduce through the same reducer path as root. */
  apply(update: NormalizedUpdate): boolean;
  /** Subagents came or got a new title: name them again in tool calls. */
  refreshSessionLinks(): void;
  /** Its owning generation was retired. Cheap, unlike `snapshot()`, which copies every row. */
  historical(): boolean;
  /** Renders text still waiting first, so the copy is complete. */
  snapshot(): ChildSnapshot;
  /** Per-child rollback entry — restores the reducer items
   * and the node flags captured by snapshot() (mirrors the root's
   * reducer.restore(preReplay) staging/rollback). */
  restoreSnapshot(pre: ChildSnapshot): void;
  /** The child's own session_info_update title (never the association label). */
  ownTitle(): string | undefined;
  usageRecord(): ChildUsageRecord;
  /** Read-only reported commands — never a composer source. */
  commandsRecord(): SlashCommandView[] | undefined;
  optionsRecord(): SessionOptionsView | undefined;
  viewState(): ChildViewState;
  setViewState(patch: Partial<ChildViewState>): void;
  /** Mark confirmed records historical (generation retire/invalidate). */
  markHistorical(): void;
  /** Teardown child-dispose — clears presentation/request
   * state (view slots, pending-cancel flag); recorded outcomes stay readable
   * and historical. No wire access, no process involvement. */
  dispose(): void;
  /** A restored/continued node is current again (generation restore). */
  markCurrent(): void;
  /** The pinned request-only restore context, if any. */
  requestOnly(): RequestOnlyContext | undefined;
  setRequestOnly(ctx: RequestOnlyContext): void;
  clearRequestOnly(): void;
  /** Directed messages reduce into the child's own transcript.
   * `false` = a whole-message upsert changed no field (no progress). */
  applySessionMessage(ops: SessionMessageOps): boolean;
  applySessionMessageChunk(ops: SessionMessageChunkOps): boolean;
  /** A host-written row (an error record) in the child's own transcript; returns its row id. */
  appendHostRow(item: Omit<Extract<TimelineItem, { type: "notice" }>, "id">): string;
  /** Association title patch state (whole-field). */
  setAssociationTitle(title: string | undefined): void;
  /** Non-empty association title → own title → `Subagent N`. */
  displayTitle(): string;
  /** Re-materialize effective dirs from the parent chain
   * at each patch. Invalid reported values keep the last valid effective
   * value and report through `onInvalid` (diagnosed, never presented). */
  applyDirectories(
    dirs: { cwd: DirectoryPatch; additionalDirectories: DirectoriesPatch },
    parentEffective: () => EffectiveDirs,
    onInvalid: (field: "cwd" | "additionalDirectories") => void,
  ): void;
  effectiveDirs(): Readonly<EffectiveDirs>;
  /** Receipt-time directory context of a tool call. */
  receiptContext(toolCallId: string): ReceiptContext | undefined;
  /** Node-local pending-cancel flag — cleared only by the
   * authoritative events (idle snapshot, generation retire/loss, send failure);
   * wire noise (running/unknown/metadata frames) can never reset it. */
  setCancelPending(pending: boolean): void;
  cancelPending(): boolean;
  /** The last association work-state seen for this child — the single owner
   * of retained grouping/label evidence, kept through markHistorical so a
   * stored idle outcome still groups after invalidation (groups never
   * dissolve on connection loss). `childRowJoins.retainedWorkStateOf` is the
   * one reader; restoreSnapshot intentionally leaves this value intact.
   * Undefined = never observed. */
  setWorkState(view: WorkStateView): void;
  lastWorkState(): WorkStateView | undefined;
};

/** The live child node of one chat by its host-minted id. */
export function childNodeOf<T extends { childId: string }>(
  owner: { childNodes(): readonly T[] } | undefined,
  childId: string,
): T | undefined {
  return owner?.childNodes().find((node) => node.childId === childId);
}

export function createChildNode(args: {
  rootChatId: string;
  childId: string;
  childSessionId: string;
  lifetime: number;
  ports: ChildNodePorts;
}): ChildNode {
  const key = `${args.rootChatId}:${args.childId}`;
  const reducer = createTimelineReducer(key, {
    log: args.ports.log,
    budget: args.ports.budget,
    // Like the root: a chunk only adds text, and the whole message is rendered
    // once for all chunks that arrived together.
    scheduler: createPresentationScheduler(args.ports.presentationPorts ?? eventLoopPresentationPorts()),
    sessionTarget: (sessionId) => args.ports.sessionTarget?.(sessionId),
    onPresent: emitEnvelope,
  });
  let rev = 0;
  let ownTitle: string | undefined;
  let usage: ChildUsageRecord = { reported: false };
  let commands: SlashCommandView[] | undefined;
  let options: SessionOptionsView | undefined;
  let view: ChildViewState = {};
  let associationTitle: string | undefined;
  /** Directories this child reported itself; everything else is inherited live. */
  let ownDirs: EffectiveDirs = {};
  let parentDirs: () => EffectiveDirs = () => ({});
  function effectiveDirs(): EffectiveDirs {
    const parent = parentDirs();
    const cwd = ownDirs.cwd ?? parent.cwd;
    const additional = ownDirs.additionalDirectories ?? parent.additionalDirectories;
    return {
      ...(cwd !== undefined ? { cwd } : {}),
      ...(additional !== undefined ? { additionalDirectories: [...additional] } : {}),
    };
  }
  let historical = false;
  let cancelPending = false;
  // The retained last work-state — survives
  // markHistorical (grouping evidence for idle groups).
  let workState: WorkStateView | undefined;
  let requestOnly: RequestOnlyContext | undefined;
  const receipts = new Map<string, ReceiptContext>();
  let dmSeq = 0;
  let hostRowSeq = 0;
  const directed: DirectedMessageStore = createDirectedMessageStore({
    applyItem: (item) => { emitEnvelope(reducer.applyDirectedMessage(item)); },
    nextId: () => `dm-${++dmSeq}`,
    render: renderMarkdown,
    diagnostic: (kind, message) => {
      args.ports.log[diagnosticLogLevel(kind)](`childNode: ${kind}: ${message}`);
      args.ports.diagnostic?.(kind, message);
    },
    isKnownParticipant: (sessionId) => args.ports.isKnownParticipant?.(sessionId) ?? false,
    displayNameOf: (sessionId) => args.ports.displayNameOf?.(sessionId),
  });

  /** Settle only the open thought at a child turn boundary. Tool
   * rows keep their last truthful status — an idle/historical child must not
   * rewrite a tool outcome that never arrived. */
  function finalizeOpenRuns(): void {
    emitEnvelope(reducer.finalizeThought());
  }

  /** The child reducer already produces root-shaped
   * envelopes. Record the child's own rev for every accepted envelope, then
   * forward timeline ops only — usage/meta/commands/options became node
   * records above and are never rows. */
  function emitEnvelope(envelope: Envelope | null): void {
    if (envelope === null) return;
    rev = envelope.rev;
    const op = envelope.op;
    if (op.kind === "usage" || op.kind === "meta" || op.kind === "commands" || op.kind === "options") return;
    args.ports.onOp?.({ childId: args.childId, rev: envelope.rev, op });
  }

  return {
    childId: args.childId,
    childSessionId: args.childSessionId,
    lifetime: args.lifetime,
    refreshSessionLinks() {
      for (const envelope of reducer.refreshSessionLinks()) emitEnvelope(envelope);
    },
    apply(update) {
      // Capture the effective directory context at receipt — a
      // later directory change can never retarget an earlier location/diff.
      // The context is committed only when the reducer ACCEPTS the
      // frame; a rejected tool-call frame must not poison the id's receipt.
      const pendingReceiptId = update.kind === "tool" && update.toolCallId !== "" && !receipts.has(update.toolCallId)
        ? update.toolCallId
        : undefined;
      const envelope = reducer.apply(update);
      const deferred = envelope === null && reducer.lastApplyDeferred();
      if (envelope !== null && pendingReceiptId !== undefined) receipts.set(pendingReceiptId, effectiveDirs());
      if (envelope === null && !deferred) return false;
      if (envelope !== null) {
        emitEnvelope(envelope);
        const op = envelope.op;
        // Child meta mirrors the root applyUpdate interception: usage/title/
        // commands/options are independent read-only node records,
        // never timeline rows and never inherited from the root.
        if (op.kind === "usage") {
          usage = {
            reported: true,
            usage: resolveUsage(usage.reported ? usage.usage : undefined, op),
            historical: false,
          };
          return true;
        }
        if (op.kind === "meta") {
          // A time-only session_info_update carries no title and keeps the last one.
          if (op.title !== undefined) ownTitle = op.title;
          return true;
        }
        if (op.kind === "commands") {
          commands = op.commands;
          return true;
        }
        if (op.kind === "options") {
          if (op.configOptions !== undefined) {
            options = { source: "configOptions", options: op.configOptions as ConfigOptionView[] };
          } else if (op.currentModeId !== undefined) {
            if (options?.source === "modes") options = { ...options, currentId: op.currentModeId };
            else args.ports.log[ignoredModeUpdateLevel(options?.source)](`childNode: current_mode_update ignored (no legacy modes active for ${key})`);
          }
          return true;
        }
      }
      // Timeline ops stay inside the child's reducer/rev stream; nothing is
      // emitted to the root transcript (phase 21 consumes snapshots).
      return true;
    },
    historical: () => historical,
    snapshot() {
      // First: rendering the waiting text raises `rev`.
      const items = reducer.snapshot();
      return {
        childId: args.childId,
        childSessionId: args.childSessionId,
        rev,
        items,
        historical,
        cancelPending,
        usage,
        ...(ownTitle !== undefined ? { ownTitle } : {}),
        ...(associationTitle !== undefined ? { associationTitle } : {}),
        ...(commands !== undefined ? { commands: commands.slice() } : {}),
        ...(options !== undefined ? { options } : {}),
        ownDirs,
        ...(requestOnly !== undefined ? { requestOnly } : {}),
        // never included: the overlay is host state, not agent snapshot data
      };
    },
    restoreSnapshot(pre) {
      reducer.restore(pre.items);
      directed.restore(pre.items);
      rev = pre.rev;
      historical = pre.historical;
      cancelPending = pre.cancelPending ?? false;
      requestOnly = pre.requestOnly;
      usage = pre.usage ?? { reported: false };
      ownTitle = pre.ownTitle;
      associationTitle = pre.associationTitle;
      commands = pre.commands !== undefined ? pre.commands.slice() : undefined;
      options = pre.options;
      ownDirs = pre.ownDirs ?? {};
      receipts.clear(); // a replayed tool-call receipt never survives a rollback
    },
    ownTitle: () => ownTitle,
    usageRecord: () => usage,
    commandsRecord: () => (commands === undefined ? undefined : commands.slice()),
    optionsRecord: () => options,
    viewState: () => view,
    setViewState(patch) {
      view = { ...view, ...patch };
    },
    markHistorical() {
      historical = true;
      finalizeOpenRuns();
      // Generation retire/loss clears the pending flag — a
      // stale pending flag on a retired node would never receive its idle.
      cancelPending = false;
      if (usage.reported) usage = { ...usage, historical: true };
    },
    dispose() {
      finalizeOpenRuns();
      view = {};
      cancelPending = false;
      historical = true;
      if (usage.reported) usage = { ...usage, historical: true };
    },
    markCurrent() {
      historical = false;
      if (usage.reported) usage = { ...usage, historical: false };
    },
    requestOnly: () => requestOnly,
    setRequestOnly(ctx) { requestOnly = ctx; },
    clearRequestOnly() { requestOnly = undefined; },
    appendHostRow(item) {
      const id = `child-notice-${++hostRowSeq}`;
      emitEnvelope(reducer.hostAppendEnvelope({ ...item, id }));
      return id;
    },
    setAssociationTitle(title) {
      associationTitle = title !== undefined && title.length > 0 ? title : undefined;
    },
    displayTitle() {
      if (associationTitle !== undefined) return associationTitle;
      if (ownTitle !== undefined && ownTitle.length > 0) return ownTitle;
      return `Subagent ${args.lifetime}`;
    },
    applyDirectories(dirs, parentEffective, onInvalid) {
      parentDirs = parentEffective;
      if (dirs.cwd.kind === "set") {
        if (!isAbsoluteDirectory(dirs.cwd.value)) onInvalid("cwd");
        else ownDirs = { ...ownDirs, cwd: dirs.cwd.value };
      } else if (dirs.cwd.kind === "clear") {
        // null returns the field to inheritance
        const { cwd: _drop, ...rest } = ownDirs;
        ownDirs = rest;
      }
      if (dirs.additionalDirectories.kind === "set") {
        const values = dirs.additionalDirectories.value;
        if (!values.every(isAbsoluteDirectory)) onInvalid("additionalDirectories");
        else ownDirs = { ...ownDirs, additionalDirectories: [...values] }; // [] = explicit none
      } else if (dirs.additionalDirectories.kind === "clear") {
        const { additionalDirectories: _drop, ...rest } = ownDirs;
        ownDirs = rest;
      }
    },
    effectiveDirs,
    receiptContext: (toolCallId) => receipts.get(toolCallId),
    setCancelPending(pending) {
      // A retired node can never re-arm the flag —
      // a stale activation attempt on a historical generation is inert.
      if (pending && historical) return;
      cancelPending = pending;
    },
    cancelPending: () => cancelPending,
    setWorkState(next) {
      const stopped = isConfirmedCancelled(next) && (workState === undefined || !isConfirmedCancelled(workState));
      workState = next;
      if (next.kind === "idle") finalizeOpenRuns();
      if (stopped) for (const patch of reducer.cancelCompactions()) emitEnvelope(patch);
    },
    lastWorkState: () => workState,
    applySessionMessage(ops) {
      return directed.applyUpsert(ops, args.childSessionId);
    },
    applySessionMessageChunk(ops) {
      return directed.applyChunk(ops, args.childSessionId);
    },
  };
}

/** Overlay projection for a child's displayed work state —
 * the SINGLE documented seam for the work-state overlay
 * (review fix: ChildSnapshot stays pure agent state; the overlay is computed
 * from a workState view + the node's pending-cancel flag, never stored). */
export function childWorkStateView(
  stored: import("./workState.js").WorkStateView,
  node: { cancelPending(): boolean },
): WorkStateWithCancel {
  return withCancelPending(stored, node.cancelPending());
}
