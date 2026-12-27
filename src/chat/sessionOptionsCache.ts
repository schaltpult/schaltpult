// 8D3: the session option and slash-command caches out of
// createChatAggregate. One factory owns the captured options view, the
// advertised command list, the serialized option-RPC chain and the
// pre-session picks; the aggregate keeps lifecycle/connection/restore logic
// and supplies every non-cache read through the typed ctx. Moved bodies are
// the pre-extraction text; only closure access became `ctx.*`. No
// module-scope mutable state anywhere in this family.

import type { GenerationOwner } from "./chatTypes.js";
import { chatDebug, chatNow } from "./chatDebug.js";
import { ignoredModeUpdateLevel } from "../subagents/diagnostic.js";
import {
  configOptionViewsV2,
  LEGACY_MODE_OPTION_ID,
  parseAvailableCommandsV2,
  type ConfigOptionView,
  type SessionOptionsView,
  type SlashCommandView,
  captureSessionOptions,
  parseConfigOptions,
  wireOptionValue,
} from "../domain/acpProjection.js";
import { orderPicksByAdvertised } from "../presentation/sessionOptions.js";
import type { ProtocolVersion } from "../domain/agentProtocol.js";
import type { InitialConfigOption } from "../protocol/peer.js";
import type { SessionMetaOp } from "../timeline/types.js";
import { fieldsOf, isPlainObject } from "../util/guards.js";
import type { Log } from "../util/log.js";
import type { LifecycleState } from "../connection/lifecycle.js";

export type OptionRpcResult = { ok: true } | { ok: false; reason: string };

/** Every non-cache aggregate fact the moved bodies read. Reassigned closure
 * variables are functions, so the call site reads the live value. */
export type InitialOptionsGate = {
  phase(): LifecycleState["phase"];
  mayCreate(): boolean;
  waiting(): number;
};

export type SessionOptionsCacheCtx = {
  readonly chatId: string;
  readonly cwd: string;
  readonly deps: {
    log: Log;
    onCommands?(commands: SlashCommandView[]): void;
    onSessionOptions?(view: SessionOptionsView, spawnedFingerprint: string): void;
    onSessionInfo?(info: { meta?: boolean }): void;
    onOptionError?(configId: string, reason: string): void;
  };
  readonly owns: (owner: GenerationOwner) => boolean;
  readonly protocolVersionOf: (owner: GenerationOwner) => ProtocolVersion | undefined;
  current(): GenerationOwner | undefined;
  /** Fingerprint of the agent definition the live process was spawned with. */
  spawnedFingerprint(): string;
};

export type SessionOptionsCache = {
  captureSessionLists(owner: GenerationOwner, response: unknown): void;
  /** Background `session/options` response: capture, overlay still-valid picks,
   * then one meta; optimistic picks are never persisted. */
  applySessionOptionsResponse(owner: GenerationOwner, response: unknown): void;
  /** Pending config picks for `session/new`, ordered by the agent's option list;
   *  legacy modes picks are excluded. */
  initialConfigOptions(): InitialConfigOption[];
  /** The single options-changed notification: persists the current view
   * (`persist: false` for an optimistic pre-RPC pick) then asks for a meta re-projection. */
  commitOptions(options?: { persist?: boolean }): void;
  applyPickToView(view: SessionOptionsView, configId: string, value: string): SessionOptionsView;
  runOptionRpc(
    owner: GenerationOwner,
    configId: string,
    value: string,
    signal: AbortSignal,
  ): Promise<OptionRpcResult>;
  applyCommandsOp(op: Extract<SessionMetaOp, { kind: "commands" }>): void;
  applyOptionsOp(op: Extract<SessionMetaOp, { kind: "options" }>): void;
  setOption(configId: string, value: string): Promise<OptionRpcResult>;
  availableCommands(): SlashCommandView[] | undefined;
  sessionOptions(): SessionOptionsView | undefined;
  setSessionOptions(view: SessionOptionsView | undefined): void;
  setAvailableCommands(commands: SlashCommandView[] | undefined): void;
  /** The live map promptDelivery mutates while applying first-send picks. */
  pendingOptionPicks(): Map<string, string>;
  enqueueOptionRpc: <T>(run: () => Promise<T>) => Promise<T>;
  requestInitial(owner: GenerationOwner, gate: InitialOptionsGate): void;
  rearmInitial(owner: GenerationOwner, gate: InitialOptionsGate): void;
  /** Adopt an opened/resumed session: capture lists, drop stale picks, commit. */
  adoptOpened(owner: GenerationOwner, response: unknown): void;
  /** Adopt the first-send session/new response: capture lists, merge queued
   * picks, commit, then apply the picks over the wire in order. */
  /** Returns a promise only when an option RPC is awaited; undefined means
   * the adoption finished synchronously (no await hop). */
  adoptNewSession(owner: GenerationOwner, response: unknown, options: NewSessionAdoption): Promise<void> | undefined;
};

export type NewSessionAdoption = {
  takesInitialOptions: boolean;
  signal: AbortSignal;
  /** Called after each option RPC settles; throws when the attempt was abandoned. */
  abandonIfSuperseded(): void;
  /** Drains updates buffered before the session id was known. */
  drainPending(): void;
};

function configOptionsView(options: ConfigOptionView[] | undefined): SessionOptionsView {
  return options !== undefined && options.length > 0 ? { source: "configOptions", options } : { source: "none" };
}

/** A pick the start of a session still has to send. `settle` answers a choice
 * the user made after session/new; an earlier pick was answered when it was made. */
type WaitingPick = { readonly value: string; readonly settle?: (result: OptionRpcResult) => void };

type StartingPicks = {
  readonly owner: GenerationOwner;
  /** Sent first to last; one per option, so a newer choice replaces the older one. */
  waiting: Map<string, WaitingPick>;
  /** What the agent reported, without the picks that are only shown. */
  confirmed: SessionOptionsView;
};

/** A pick needs no follow-up request when the session setup response already
 * reports that exact value. */
function pickInEffect(view: SessionOptionsView, configId: string, value: string): boolean {
  if (view.source === "configOptions") {
    return view.options.find((option) => option.id === configId)?.currentValue === value;
  }
  if (view.source === "modes") return configId === LEGACY_MODE_OPTION_ID && view.currentId === value;
  return false;
}

export function createSessionOptionsState(ctx: SessionOptionsCacheCtx): SessionOptionsCache {
  let availableCommands: SlashCommandView[] | undefined;
  let sessionOptions: SessionOptionsView | undefined;
  // One FIFO chain per chat — rapid picks serialize, none dropped.
  const enqueueOptionRpc = createRpcQueue();
  // Pre-session picks (configId → value, last-write-wins),
  // applied between session/new and session/prompt on the first send.
  const pendingOptionPicks = new Map<string, string>();
  const pendingPickKinds = new Map<string, "config" | "legacy-mode">();
  // Set while a new session gets its picks, before the first prompt.
  let starting: StartingPicks | undefined;

  /** A change the agent reported or accepted: a later refusal keeps it. */
  function applyReported(change: (view: SessionOptionsView | undefined) => SessionOptionsView | undefined): void {
    sessionOptions = change(sessionOptions);
    if (starting !== undefined) starting.confirmed = change(starting.confirmed) ?? starting.confirmed;
  }

  function commitOptions({ persist = true }: { persist?: boolean } = {}): void {
    if (persist) ctx.deps.onSessionOptions?.(sessionOptions ?? { source: "none" }, ctx.spawnedFingerprint());
    ctx.deps.onSessionInfo?.({ meta: true });
  }

  /** A setup response (`session/new`, `session/resume`) replaces the lists
   * the client holds; the caller notifies once its picks are merged. v1 keeps
   * its never-both capture; v2 has no modes and its commands are tagged. */
  function captureSessionLists(owner: GenerationOwner, response: unknown): void {
    captureSessionListsInner(owner, response);
    const view = sessionOptions;
    const shape = view === undefined || view.source === "none"
      ? "source=none"
      : view.source === "modes"
        ? `source=modes available=${view.available.length} current=${view.currentId ?? "none"}`
        : `source=configOptions ${view.options.map((o) => `${o.id}=${o.currentValue}`).join(" ")}`;
    chatDebug(ctx.deps, owner.identity, `session options applied (${shape})`);
  }
  function captureSessionListsInner(owner: GenerationOwner, response: unknown): void {
    if (ctx.protocolVersionOf(owner) !== 2) {
      sessionOptions = captureSessionOptions(response);
      return;
    }
    const raw = isPlainObject(response) ? response : {};
    sessionOptions = configOptionsView(configOptionViewsV2(raw.configOptions));
    const commands = parseAvailableCommandsV2(raw.availableCommands) ?? [];
    if (JSON.stringify(availableCommands ?? []) !== JSON.stringify(commands)) {
      availableCommands = commands.length > 0 ? commands : undefined;
      ctx.deps.onCommands?.(commands);
    }
  }

  /** Overlay one pending pick only while its option and value still exist. */
  function applyValidPick(view: SessionOptionsView, configId: string, value: string): SessionOptionsView {
    if (view.source === "modes") {
      if (configId !== LEGACY_MODE_OPTION_ID || !view.available.some((mode) => mode.id === value)) return view;
      return { ...view, currentId: value };
    }
    if (view.source !== "configOptions") return view;
    const option = view.options.find((candidate) => candidate.id === configId);
    if (option === undefined || !option.values.some((candidate) => candidate.value === value)) return view;
    return {
      source: "configOptions",
      options: view.options.map((candidate) =>
        candidate.id === configId ? { ...candidate, currentValue: value } : candidate),
    };
  }

  function applySessionOptionsResponse(owner: GenerationOwner, response: unknown): void {
    if (!ctx.owns(owner) || owner.sessionId !== undefined) return;
    captureSessionLists(owner, response);
    if (sessionOptions?.source === "modes" && pendingOptionPicks.has(LEGACY_MODE_OPTION_ID)) {
      pendingPickKinds.set(LEGACY_MODE_OPTION_ID, "legacy-mode");
    }
    if (pendingOptionPicks.size > 0) {
      let merged = sessionOptions ?? { source: "none" as const };
      for (const [configId, value] of pendingOptionPicks) merged = applyValidPick(merged, configId, value);
      sessionOptions = merged;
    }
    commitOptions({ persist: pendingOptionPicks.size === 0 });
  }

  function initialConfigOptions(): InitialConfigOption[] {
    const view = sessionOptions;
    const entries = [...pendingOptionPicks.entries()].filter(([configId]) =>
      pendingPickKinds.get(configId) !== "legacy-mode"
      && !(view?.source === "modes" && configId === LEGACY_MODE_OPTION_ID));
    return orderPicksByAdvertised(view, entries).map(([configId, value]) => ({ configId, value: wireOptionValue(view, configId, value) }));
  }

  /** Fold one pick into a view locally (fallback
   * shape) — a modes view moves currentId for the "mode" pick, a
   * configOptions view maps currentValue for the picked id. */
  function applyPickToView(view: SessionOptionsView, configId: string, value: string): SessionOptionsView {
    if (view.source === "modes") {
      return configId === LEGACY_MODE_OPTION_ID ? { ...view, currentId: value } : view;
    }
    if (view.source !== "configOptions") return view;
    return {
      source: "configOptions",
      options: view.options.map((o) => (o.id === configId ? { ...o, currentValue: value } : o)),
    };
  }

  /** Shared RPC core: set_config_option (or legacy set_mode). Mutates and
   * commits sessionOptions only on success (complete-state replacement /
   * fallback); a failure emits nothing and keeps the caller's view, so the
   * caller restores it first and then notifies. */
  function runOptionRpc(
    owner: GenerationOwner,
    configId: string,
    value: string,
    signal: AbortSignal,
  ): Promise<OptionRpcResult> {
    const startedAt = chatNow(ctx.deps);
    chatDebug(ctx.deps, owner.identity, `option change requested (configId=${configId})`);
    const result = runOptionRpcInner(owner, configId, value, signal);
    // Side branch: the caller still awaits the original promise unchanged.
    void result.then(
      (outcome) => chatDebug(ctx.deps, owner.identity, `option change ${outcome.ok ? "applied" : "refused"} (configId=${configId}) in ${chatNow(ctx.deps) - startedAt}ms`),
      () => chatDebug(ctx.deps, owner.identity, `option change failed (configId=${configId}) after ${chatNow(ctx.deps) - startedAt}ms`),
    );
    return result;
  }
  async function runOptionRpcInner(
    owner: GenerationOwner,
    configId: string,
    value: string,
    signal: AbortSignal,
  ): Promise<OptionRpcResult> {
    const legacy = sessionOptions?.source === "modes" && configId === LEGACY_MODE_OPTION_ID;
    try {
      if (legacy) {
        const setMode = owner.connection!.peer.setMode;
        if (setMode === undefined) return { ok: false as const, reason: "modes are not supported by this connection" };
        await setMode(owner.sessionId!, value, signal);
        if (!ctx.owns(owner)) return { ok: false as const, reason: "chat is not ready" };
        applyReported((view) => view?.source === "modes" ? { ...view, currentId: value } : view);
        commitOptions();
        return { ok: true as const };
      }
      const wireValue = wireOptionValue(sessionOptions, configId, value);
      const response = await owner.connection!.peer.setConfigOption({
        sessionId: owner.sessionId!,
        configId,
        ...(typeof wireValue === "boolean" ? { valueType: "boolean", value: wireValue } : { valueType: "id", value: wireValue }),
        signal,
      });
      if (!ctx.owns(owner)) return { ok: false as const, reason: "chat is not ready" };
      // Complete-state replacement: cascades are visible.
      const rawOptions = fieldsOf(response).configOptions;
      const replaceValue = (): void =>
        applyReported((view) => view?.source === "configOptions" ? applyPickToView(view, configId, value) : view);
      if (ctx.protocolVersionOf(owner) === 2) {
        if (Array.isArray(rawOptions)) applyReported(() => configOptionsView(configOptionViewsV2(rawOptions)));
        else replaceValue();
      } else {
        const replaced = parseConfigOptions(rawOptions);
        if (replaced !== undefined && replaced.length > 0) applyReported(() => ({ source: "configOptions", options: replaced }));
        else replaceValue();
      }
      commitOptions();
      return { ok: true as const };
    } catch (error) {
      return { ok: false as const, reason: error instanceof Error ? error.message : String(error) };
    }
  }

  /** The update router's accepted commands meta — an aggregate field. */
  function applyCommandsOp(op: Extract<SessionMetaOp, { kind: "commands" }>): void {
    if (availableCommands === undefined ||
      JSON.stringify(availableCommands) !== JSON.stringify(op.commands)) {
      ctx.deps.onCommands?.(op.commands);
    }
    availableCommands = op.commands;
    ctx.deps.onSessionInfo?.({ meta: true });
  }

  /** The update router's options meta. configOptions is the
   * authoritative channel when active. */
  function applyOptionsOp(op: Extract<SessionMetaOp, { kind: "options" }>): void {
    const { configOptions, currentModeId } = op;
    if (configOptions !== undefined) {
      applyReported(() => configOptionsView(configOptions));
      commitOptions();
    } else if (currentModeId !== undefined) {
      if (sessionOptions?.source === "modes") {
        applyReported((view) => view?.source === "modes" ? { ...view, currentId: currentModeId } : view);
        commitOptions();
      } else {
        // config_option_update is the authoritative channel when active — a
        // legacy mode update is ignored, visibly logged, never fatal.
        ctx.deps.log[ignoredModeUpdateLevel(sessionOptions?.source)](`chatAggregate: current_mode_update ignored (no legacy modes active for ${ctx.chatId})`);
      }
    }
  }

  function setOption(configId: string, value: string): Promise<OptionRpcResult> {
    const owner = ctx.current();
    if (!owner || !ctx.owns(owner) || !owner.connection) return Promise.resolve({ ok: false, reason: "chat is not ready" });
    const legacy = sessionOptions?.source === "modes" && configId === LEGACY_MODE_OPTION_ID;
    if (sessionOptions?.source === "modes" && !legacy) {
      return Promise.resolve({ ok: false, reason: "legacy modes expose a single mode picker" });
    }
    // No session yet — record the pick; the first send
    // applies it between session/new and session/prompt. configId/value
    // were validated against the host option view by the intent validator.
    if (owner.sessionId === undefined) {
      pendingOptionPicks.set(configId, value);
      pendingPickKinds.set(configId, legacy ? "legacy-mode" : "config");
      if (sessionOptions !== undefined) sessionOptions = applyPickToView(sessionOptions, configId, value);
      // Optimistic until the first send applies it: meta only, never the cache.
      commitOptions({ persist: false });
      return Promise.resolve({ ok: true });
    }
    if (starting?.owner === owner) return chooseDuringStart(starting, configId, value);
    return enqueueOptionRpc(async () => {
      if (!ctx.owns(owner) || !owner.connection) return { ok: false as const, reason: "chat is not ready" };
      const result = await runOptionRpc(owner, configId, value, owner.cancellation.signal);
      // Success committed inside runOptionRpc; a failure is only a re-read
      // of the unchanged authoritative view.
      if (!result.ok && ctx.owns(owner)) ctx.deps.onSessionInfo?.({ meta: true });
      return result;
    });
  }

  /** A choice while the session gets its picks joins them, so it is sent after
   * an older one for the same option and before the first prompt. */
  function chooseDuringStart(start: StartingPicks, configId: string, value: string): Promise<OptionRpcResult> {
    return new Promise((settle) => {
      const older = start.waiting.get(configId);
      start.waiting.set(configId, { value, settle });
      // A replaced pick keeps its place. A new one takes the agent's order: a
      // model change can reset an option that comes after it.
      if (older === undefined) start.waiting = new Map(orderPicksByAdvertised(start.confirmed, [...start.waiting]));
      older?.settle?.({ ok: true }); // never sent, so there is no failure to show
      if (sessionOptions !== undefined) sessionOptions = applyPickToView(sessionOptions, configId, value);
      commitOptions({ persist: false });
    });
  }

  /** Debug: a ready chat without a session is complete, not stuck. */
  function noteAwaitingFirstPrompt(owner: GenerationOwner, gate: InitialOptionsGate): void {
    if (!ctx.owns(owner) || owner.sessionId !== undefined || gate.waiting() > 0) return;
    chatDebug(ctx.deps, owner.identity, "waiting for the first prompt (session/new is sent with it)");
  }

  const sessionOptionsRequested = new WeakSet<GenerationOwner>();

  /** One background `session/options` per ready-without-session episode; never
   * blocks or delays a prompt, and a progress-creating queue suppresses it. */
  function requestSessionOptions(owner: GenerationOwner, gate: InitialOptionsGate): void {
    if (!ctx.owns(owner) || owner.sessionId !== undefined || owner.connection === undefined) return;
    if (owner.capabilities?.sessionOptions !== true) return;
    if (gate.phase() !== "ready" || owner.operation !== undefined) return;
    if (!gate.mayCreate() || gate.waiting() > 0) return;
    if (sessionOptionsRequested.has(owner)) return;
    sessionOptionsRequested.add(owner);
    const startedAt = chatNow(ctx.deps);
    void owner.connection.peer.sessionOptions({ cwd: ctx.cwd, signal: owner.cancellation.signal }).then(
      (response) => {
        if (!ctx.owns(owner) || owner.sessionId !== undefined) return;
        applySessionOptionsResponse(owner, response);
      },
      (error: unknown) => {
        chatDebug(
          ctx.deps,
          owner.identity,
          `session/options failed (${error instanceof Error ? error.name : typeof error}) after ${chatNow(ctx.deps) - startedAt}ms`,
        );
      },
    );
  }

  function requestInitial(owner: GenerationOwner, gate: InitialOptionsGate): void {
    noteAwaitingFirstPrompt(owner, gate);
    requestSessionOptions(owner, gate);
  }
  function rearmInitial(owner: GenerationOwner, gate: InitialOptionsGate): void {
    sessionOptionsRequested.delete(owner);
    requestSessionOptions(owner, gate);
  }

  function adoptOpened(owner: GenerationOwner, response: unknown): void {
    captureSessionLists(owner, response); // Refresh seam
    pendingOptionPicks.clear(); // Captured state is authoritative
    commitOptions();
  }

  function adoptNewSession(
    owner: GenerationOwner,
    response: unknown,
    { takesInitialOptions, signal, abandonIfSuperseded, drainPending }: NewSessionAdoption,
  ): Promise<void> | undefined {
    // Never-both capture from the session/new response.
    captureSessionLists(owner, response);
    // Queued pre-session picks merge into the
    // captured view BEFORE the first emit (pickers never flash the
    // agent default), then apply over the wire BEFORE session/prompt.
    const capturedOptions = sessionOptions ?? { source: "none" as const };
    const pendingPicks = [...pendingOptionPicks.entries()];
    if (pendingPicks.length > 0) {
      let merged = capturedOptions;
      for (const [pickId, pickValue] of pendingPicks) merged = applyPickToView(merged, pickId, pickValue);
      sessionOptions = merged;
    }
    // One commit: the first meta frame carries the merged view. A pick the
    // agent was given and did not take never becomes the per-agent cache prefill.
    const optimistic = takesInitialOptions
      && pendingPicks.some(([pickId, pickValue]) => !pickInEffect(capturedOptions, pickId, pickValue));
    commitOptions({ persist: !optimistic });
    if (pendingPicks.length > 0) {
      const picks = takesInitialOptions ? orderPicksByAdvertised(capturedOptions, pendingPicks) : pendingPicks;
      pendingOptionPicks.clear();
      let index = 0;
      // Picks already in effect need no RPC; skip them synchronously so an
      // adoption with nothing to send does not introduce an await hop.
      while (index < picks.length
        && takesInitialOptions
        && pickInEffect(capturedOptions, picks[index]![0], picks[index]![1])) index += 1;
      if (index < picks.length) {
        return applyPendingPicks(owner, picks.slice(index), capturedOptions, {
          takesInitialOptions,
          signal,
          abandonIfSuperseded,
          drainPending,
        });
      }
    }
    drainPending();
    return undefined;
  }

  async function applyPendingPicks(
    owner: GenerationOwner,
    picks: readonly [string, string][],
    capturedOptions: SessionOptionsView,
    { takesInitialOptions, signal, abandonIfSuperseded, drainPending }: NewSessionAdoption,
  ): Promise<void> {
    const start: StartingPicks = {
      owner,
      waiting: new Map(picks.map(([pickId, value]) => [pickId, { value }])),
      confirmed: capturedOptions,
    };
    starting = start;
    let finished = false;
    try {
      // Read anew each round: the user can change a choice meanwhile.
      for (let next = start.waiting.entries().next(); !next.done; next = start.waiting.entries().next()) {
        const [pickId, { value, settle }] = next.value;
        start.waiting.delete(pickId);
        // Both views: an earlier pick of this loop can reset a later option
        // that session/new had already set (a model change resets the effort).
        if (takesInitialOptions
          && pickInEffect(capturedOptions, pickId, value)
          && pickInEffect(start.confirmed, pickId, value)) {
          settle?.({ ok: true });
          continue;
        }
        // A Stop ends the start, not a change the user asked for by itself.
        const result = await enqueueOptionRpc(() =>
          runOptionRpc(owner, pickId, value, settle === undefined ? signal : owner.cancellation.signal));
        // The refusal of a choice the user has already replaced is no news.
        const replaced = start.waiting.has(pickId);
        settle?.(replaced ? { ok: true } : result);
        abandonIfSuperseded();
        if (!result.ok) {
          // Failure never aborts the turn: restore what the agent last
          // reported (no optimistic value survives) and report through the
          // option-error seam, or to the caller that waits for the answer.
          sessionOptions = start.confirmed;
          // runOptionRpc emitted nothing: the cache drops the refused pick here.
          commitOptions();
          if (!replaced && settle === undefined) ctx.deps.onOptionError?.(pickId, result.reason);
        }
      }
      finished = true;
    } finally {
      if (starting === start) starting = undefined;
      if (!finished) leaveStart(start);
    }
    drainPending();
  }

  /** The first send was given up: its own picks end with it, a change the user
   * made meanwhile goes to the session like any other. */
  function leaveStart(start: StartingPicks): void {
    if (ctx.owns(start.owner)) {
      sessionOptions = start.confirmed;
      commitOptions({ persist: false });
    }
    for (const [configId, { value, settle }] of start.waiting) {
      if (settle !== undefined) void setOption(configId, value).then(settle);
    }
  }

  return {
    captureSessionLists,
    applySessionOptionsResponse,
    initialConfigOptions,
    commitOptions,
    applyPickToView,
    runOptionRpc,
    applyCommandsOp,
    applyOptionsOp,
    setOption,
    availableCommands: () => (availableCommands === undefined ? undefined : availableCommands.slice()),
    sessionOptions: () => sessionOptions,
    setSessionOptions: (view) => { sessionOptions = view; },
    setAvailableCommands: (commands) => { availableCommands = commands?.slice(); },
    pendingOptionPicks: () => pendingOptionPicks,
    enqueueOptionRpc,
    requestInitial,
    rearmInitial,
    adoptOpened,
    adoptNewSession,
  };
}

/** Option RPCs serialize per chat — a FIFO promise chain that
 * never drops a queued change and never lets a rejection stall the queue. */
function createRpcQueue(): <T>(run: () => Promise<T>) => Promise<T> {
  let tail: Promise<unknown> = Promise.resolve();
  return (run) => {
    const next = tail.then(run, run);
    tail = next.catch(() => undefined);
    return next;
  };
}
