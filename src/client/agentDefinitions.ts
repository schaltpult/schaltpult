// Agent-definition editing over the configuration wire frames: each draft's
// per-layer revisions and save lock, conflicts and the removal plan. Headless:
// hosts keep their form values and drawing.

import type { ClientCommand } from "../wire/clientCommands.js";
import type { ServerFrameOf } from "../wire/standaloneFrames.js";
import {
  agentDefinitionToManagementForm, type ManagementFormValues,
} from "../discovery/agentConfig.js";
import {
  adoptedRevisions, AGENT_MANAGEMENT_COPY as COPY, cancelRemovalCommand,
  formProblem, overrideRemovedText, refusedText, rejectionOf, removalCompleteText, removalPartialText,
  removalPlanCommand, removeOverrideCommand, revisionsOf, saveCommand, savedText,
  type AgentRemovalPlan, type AgentScope, type ConfigurationEntry, type ConfigurationFacts,
  type LayerRevisions, type OutcomeText, type RejectedFrame, type Rejection,
} from "../presentation/agentManagement.js";
import { frameTable, type FrameHandlers, type ShellFrames } from "./frameHandler.js";

/** The frames of the agent-definition editor; both hosts handle every one. */
export const CONFIGURATION_FRAMES = [
  "configuration/management",
  "configuration/effective",
  "configuration/saved",
  "configuration/rejected",
  "configuration/removal-plan",
  "configuration/removal-renewed",
  "configuration/removal-refused",
  "configuration/removal-inert",
  "configuration/removal-complete",
  "configuration/removal-partial",
  "configuration/removal-cancelled",
  "configuration/removed",
] as const;

export type ConfigurationFrameTag = (typeof CONFIGURATION_FRAMES)[number];
export type ConfigurationFrameHandlers = FrameHandlers<ConfigurationFrameTag>;

/** One table slice covering every configuration frame exactly once. */
export function configurationFrameTable(handlers: ConfigurationFrameHandlers, after?: () => void): ShellFrames {
  return frameTable<ConfigurationFrameTag>("early", handlers, after);
}

/** What every draft, whatever its form holds, remembers. */
export type AgentDraftState = {
  /** Stored agent being edited; null for a new one. */
  editingName: string | null;
  /** Revisions the draft was opened against; the CAS basis per layer. */
  revisions: LayerRevisions;
  dirty: boolean;
  /** Counts edits; a save answer compares it to find edits made meanwhile. */
  edits: number;
  /** The layer the form saves to. */
  scope: AgentScope;
  /** True while the server has not answered this draft's save. */
  saving: boolean;
  saved?: string;
  overtaken?: boolean;
  rejection?: Rejection;
  problem?: string;
};

export type AgentDraftStore<D extends AgentDraftState> = {
  all(): readonly D[];
  get(key: string): D | undefined;
  set(key: string, draft: D): void;
  delete(key: string): void;
};

export const draftKey = (draft: { readonly editingName: string | null }): string => draft.editingName ?? "";

export const mapDraftStore = <D extends AgentDraftState>(drafts: Map<string, D>): AgentDraftStore<D> => ({
  all: () => [...drafts.values()],
  get: key => drafts.get(key),
  set: (key, draft) => { drafts.set(key, draft); },
  delete: key => { drafts.delete(key); },
});

/** One typed edit; TUI clears its problem with the first change. */
export function markDraftEdited(draft: AgentDraftState): void {
  draft.dirty = true;
  draft.edits += 1;
  draft.problem = undefined;
}

export type FactsChange = "same" | "adopt" | "overtaken" | "changed";

/** What a stored change means for a draft; `adoptClean` is the TUI policy. */
export function factsChangeOf(
  draft: Pick<AgentDraftState, "dirty" | "revisions">,
  entry: ConfigurationEntry | undefined,
  adoptClean: boolean,
): FactsChange {
  const now = revisionsOf(entry);
  if (now.global === draft.revisions.global && now.project === draft.revisions.project) return "same";
  if (!adoptClean) return "changed";
  if (draft.dirty || entry === undefined) return "overtaken";
  return "adopt";
}

export type AdoptOutcome =
  | { readonly kind: "gone" }
  | { readonly kind: "refused"; readonly problem: string }
  | {
    readonly kind: "adopted";
    readonly values: ManagementFormValues;
    readonly revisions: LayerRevisions;
    readonly scope: AgentScope;
  };

/** The stored value a draft takes over, or why it cannot. */
export function adoptionOf(
  draft: Pick<AgentDraftState, "revisions" | "scope" | "rejection">,
  entry: ConfigurationEntry | undefined,
  rejection: Rejection | undefined = draft.rejection,
): AdoptOutcome {
  const definition = rejection === undefined ? entry?.agentDefinition : rejection.current;
  if (definition === undefined || definition === null) return { kind: "gone" };
  const form = agentDefinitionToManagementForm(definition);
  if (!form.ok) return { kind: "refused", problem: `Refused: ${form.error}` };
  return {
    kind: "adopted",
    values: form.values,
    revisions: rejection === undefined ? revisionsOf(entry) : adoptedRevisions(draft.revisions, rejection),
    scope: rejection?.scope ?? entry?.scope ?? draft.scope,
  };
}

export type RemovalState =
  | { readonly at: "waiting"; readonly text: string }
  | { readonly at: "plan"; readonly plan: AgentRemovalPlan; readonly renewed: boolean }
  | { readonly at: "override"; readonly revision: string; readonly reveals: AgentRemovalPlan["reveals"] }
  | { readonly at: "rejected"; readonly rejection: Rejection }
  | { readonly at: "done"; readonly text: string };

export type Removal = { readonly name: string; state: RemovalState };

export type RemovalPlanOutcome = { readonly kind: "plan"; readonly plan: AgentRemovalPlan; readonly renewed: boolean };
export type RemovalRefusedOutcome = { readonly kind: "refused"; readonly name: string; readonly text: string };
export type RemovalInertOutcome = { readonly kind: "inert"; readonly text: string };
export type RemovalCompleteOutcome = { readonly kind: "complete"; readonly message: ServerFrameOf<"configuration/removal-complete">; readonly text: string; readonly result: string };
export type RemovalPartialOutcome = { readonly kind: "partial"; readonly message: ServerFrameOf<"configuration/removal-partial">; readonly text: string };
export type RemovalCancelledOutcome = { readonly kind: "cancelled"; readonly text: string };
export type RemovalRemovedOutcome = { readonly kind: "removed"; readonly message: ServerFrameOf<"configuration/removed">; readonly text: string; readonly result: string };

export type RemovalOutcome =
  | RemovalPlanOutcome
  | RemovalRefusedOutcome
  | RemovalInertOutcome
  | RemovalCompleteOutcome
  | RemovalPartialOutcome
  | RemovalCancelledOutcome
  | RemovalRemovedOutcome;

export type SavedResult<D extends AgentDraftState> = {
  readonly saved: OutcomeText;
  readonly draft?: D;
  readonly current: boolean;
  readonly edited: boolean;
};

export type RejectedResult<D extends AgentDraftState> = {
  readonly refused?: OutcomeText;
  readonly draft?: D;
  readonly current: boolean;
  /** canAdopt true for a save, false for a removal. */
  readonly conflict?: Rejection;
  /** canAdopt false, for the rejected-removal card. */
  readonly removalConflict?: Rejection;
};

export type SaveStart =
  | { readonly ok: true; readonly command: ClientCommand }
  | { readonly ok: false; readonly kind: "busy" }
  | { readonly ok: false; readonly kind: "refused"; readonly problem: string };

export type AgentDefinitionsConfig<D extends AgentDraftState> = {
  readonly drafts: AgentDraftStore<D>;
  post(message: ClientCommand): void;
  live(): boolean;
  /** The stored entry of the shown project. */
  entryOf(name: string): ConfigurationEntry | undefined;
  /** A project's display name for removal outcomes. */
  nameOf(projectId: string): string;
  /** The values held by the draft's form. */
  valuesOf(draft: D): ManagementFormValues;
  envProblemOf(draft: D): string | undefined;
  /** Replace the form with stored values; counts no edit. */
  applyValues(draft: D, values: ManagementFormValues, scope: AgentScope): void;
  createDraft(editingName: string | null, scope: AgentScope, revisions: LayerRevisions): D;
  /** The name typed in a new draft. */
  nameOfDraft(draft: D): string;
  readonly otherClient: "another client" | "another tab";
  readonly offlineNotice: string;
  /** An untouched draft takes stored values when facts change (TUI). */
  readonly adoptClean: boolean;
  /** A removal plan only applies to the removal last asked for (TUI). */
  readonly guardPlanByName: boolean;
};

export type AgentDefinitionsCore<D extends AgentDraftState> = {
  factsOf(key: string): ConfigurationFacts | undefined;
  setFacts(key: string, facts: ConfigurationFacts): void;
  entryOf(key: string, name: string): ConfigurationEntry | undefined;
  draftOf(name: string | undefined): D | undefined;
  draftFor(name: string | undefined): D | undefined;
  hasDraft(name: string | undefined): boolean;
  discardDraft(draft: D): void;
  /** External facts changed; sync every draft. Returns the adoption outcomes. */
  noteFacts(): AdoptOutcome[];
  adoptDraft(draft: D): AdoptOutcome;
  saving(): { readonly draft: D; readonly edits: number } | undefined;
  saveDraft(draft: D, options?: { revision?: string | null; scope?: AgentScope }): SaveStart;
  settleSaved(message: ServerFrameOf<"configuration/saved">): SavedResult<D>;
  reject(message: RejectedFrame): RejectedResult<D>;
  applySavedContinuation(draft: D, name: string, scope: AgentScope, revision: string): void;
  removal(): Removal | undefined;
  removalPlan(): AgentRemovalPlan | undefined;
  askRemoval(name: string, scope: AgentScope): Removal;
  sendRemoval(target: Removal, message: ClientCommand): void;
  beginOverride(name: string, revision: string, reveals: AgentRemovalPlan["reveals"]): void;
  cancelPlan(): void;
  applyPlan(plan: AgentRemovalPlan, renewed: boolean): RemovalPlanOutcome | undefined;
  rejectRemoval(rejection: Rejection): void;
  endRemoval(text: string): void;
  removalRefused(name: string): RemovalRefusedOutcome;
  removalInert(): RemovalInertOutcome;
  removalComplete(message: ServerFrameOf<"configuration/removal-complete">): RemovalCompleteOutcome;
  removalPartial(message: ServerFrameOf<"configuration/removal-partial">): RemovalPartialOutcome;
  removalCancelled(): RemovalCancelledOutcome;
  overrideRemoved(message: ServerFrameOf<"configuration/removed">): RemovalRemovedOutcome;
  dismissRemoval(): void;
  disconnected(): D | undefined;
};

export function createAgentDefinitionsCore<D extends AgentDraftState>(config: AgentDefinitionsConfig<D>): AgentDefinitionsCore<D> {
  const facts = new Map<string, ConfigurationFacts>();
  let saving: { readonly draft: D; readonly edits: number } | undefined;
  let removal: Removal | undefined;

  function adoptDraft(draft: D): AdoptOutcome {
    const name = draft.editingName ?? config.nameOfDraft(draft);
    const entry = config.entryOf(name);
    const outcome = adoptionOf(draft, entry, draft.rejection);
    if (outcome.kind === "gone") discardDraft(draft);
    else if (outcome.kind === "refused") {
      draft.rejection = undefined;
      draft.problem = outcome.problem;
    } else {
      draft.revisions = outcome.revisions;
      draft.scope = outcome.scope;
      config.applyValues(draft, outcome.values, outcome.scope);
    }
    return outcome;
  }

  function discardDraft(draft: D): void {
    const key = draftKey(draft);
    if (config.drafts.get(key) === draft) config.drafts.delete(key);
  }

  function draftOf(name: string | undefined): D | undefined {
    const key = name ?? "";
    const known = config.drafts.get(key);
    if (known !== undefined && known.saved === undefined) return known;
    if (name === undefined) {
      const draft = config.createDraft(null, "project", revisionsOf(undefined));
      config.drafts.set(key, draft);
      return draft;
    }
    const entry = config.entryOf(name);
    const form = entry === undefined ? undefined : agentDefinitionToManagementForm(entry.agentDefinition);
    if (entry === undefined || form?.ok !== true) return undefined;
    const draft = config.createDraft(name, entry.scope, revisionsOf(entry));
    config.applyValues(draft, form.values, entry.scope);
    config.drafts.set(key, draft);
    return draft;
  }

  function endRemoval(text: string): void {
    if (removal !== undefined) removal.state = { at: "done", text };
  }

  const outcomeTextWith = (kind: "complete" | "removed", message: ServerFrameOf<"configuration/removal-complete"> | ServerFrameOf<"configuration/removed">):
    { text: string; result: string } => {
    const outcome = kind === "complete"
      ? removalCompleteText(message as ServerFrameOf<"configuration/removal-complete">, config.nameOf)
      : overrideRemovedText(message as ServerFrameOf<"configuration/removed">, config.nameOf);
    endRemoval(outcome.text);
    return outcome;
  };

  return {
    factsOf: key => facts.get(key),
    setFacts(key, next) { facts.set(key, next); },
    entryOf: (key, name) => facts.get(key)?.entries.find(entry => entry.name === name),
    draftOf,
    draftFor(name) { return config.drafts.get(name ?? ""); },
    hasDraft(name) {
      const draft = config.drafts.get(name ?? "");
      return draft?.dirty === true && draft.saved === undefined;
    },
    discardDraft,
    noteFacts() {
      const outcomes: AdoptOutcome[] = [];
      for (const draft of config.drafts.all()) {
        if (draft.editingName === null || draft.saving || draft.saved !== undefined) continue;
        const entry = config.entryOf(draft.editingName);
        const change = factsChangeOf(draft, entry, config.adoptClean);
        if (change === "same") draft.overtaken = false;
        else if (change === "overtaken") draft.overtaken = true;
        else if (change === "adopt") outcomes.push(adoptDraft(draft));
      }
      return outcomes;
    },
    adoptDraft,
    saving: () => saving,
    saveDraft(draft, options = {}) {
      if (saving !== undefined) return { ok: false, kind: "busy" };
      const values = config.valuesOf(draft);
      const scope = options.scope ?? draft.scope;
      const revision = options.revision === undefined ? draft.revisions[scope] : options.revision;
      const problem = formProblem(values, config.envProblemOf(draft)) ?? (config.live() ? undefined : config.offlineNotice);
      if (problem !== undefined) return { ok: false, kind: "refused", problem };
      draft.rejection = undefined;
      draft.saving = true;
      saving = { draft, edits: draft.edits };
      const command = saveCommand(values, scope, revision);
      config.post(command);
      return { ok: true, command };
    },
    settleSaved(message) {
      const open = saving;
      saving = undefined;
      const draft = open?.draft;
      if (draft !== undefined) draft.saving = false;
      return {
        saved: savedText(message, config.entryOf(message.name)),
        ...(draft === undefined ? {} : { draft }),
        current: draft !== undefined && config.drafts.get(draftKey(draft)) === draft,
        edited: open !== undefined && draft!.edits !== open.edits,
      };
    },
    reject(message) {
      const refused = refusedText(message);
      const isSave = message.operation !== "remove";
      let draft: D | undefined;
      let current = false;
      if (isSave) {
        const open = saving;
        saving = undefined;
        draft = open?.draft;
        if (draft !== undefined) {
          draft.saving = false;
          current = config.drafts.get(draftKey(draft)) === draft;
        }
      }
      const conflict = rejectionOf(message, config.otherClient, isSave);
      const removalConflict = rejectionOf(message, config.otherClient, false);
      return {
        ...(refused === undefined ? {} : { refused }),
        ...(draft === undefined ? {} : { draft }),
        current,
        ...(refused === undefined ? { conflict, removalConflict } : {}),
      };
    },
    applySavedContinuation(draft, name, scope, revision) {
      draft.editingName = name;
      draft.revisions = { ...draft.revisions, [scope]: revision };
    },
    removal: () => removal,
    removalPlan: () => removal?.state.at === "plan" ? removal.state.plan : undefined,
    askRemoval(name, scope) {
      const layers = config.entryOf(name)?.layers;
      const revision = layers?.project?.revision;
      const next: Removal = {
        name,
        state: !config.live() ? { at: "done", text: config.offlineNotice }
          : scope === "global" ? { at: "waiting", text: COPY.preparing }
            : revision === undefined ? { at: "done", text: COPY.notRemovable(name) }
              : { at: "override", revision, reveals: layers?.global === undefined ? "none" : "global" },
      };
      removal = next;
      if (next.state.at === "waiting") config.post(removalPlanCommand(name));
      return next;
    },
    sendRemoval(target, message) {
      if (!config.live()) { target.state = { at: "done", text: config.offlineNotice }; return; }
      removal = target;
      target.state = { at: "waiting", text: COPY.removing };
      config.post(message);
    },
    beginOverride(name, revision, reveals) {
      removal = { name, state: { at: "override", revision, reveals } };
      config.post(removeOverrideCommand(name, revision));
    },
    cancelPlan() {
      if (config.live()) config.post(cancelRemovalCommand());
    },
    applyPlan(plan, renewed) {
      if (config.guardPlanByName) {
        if (plan.name !== removal?.name) return undefined;
        removal.state = { at: "plan", plan, renewed };
      } else if (removal !== undefined && removal.name === plan.name) {
        removal.state = { at: "plan", plan, renewed };
      } else {
        removal = { name: plan.name, state: { at: "plan", plan, renewed } };
      }
      return { kind: "plan", plan, renewed };
    },
    rejectRemoval(rejection) {
      if (removal !== undefined) removal.state = { at: "rejected", rejection };
    },
    endRemoval,
    removalRefused(name) {
      const text = COPY.notRemovable(name);
      endRemoval(text);
      return { kind: "refused", name, text };
    },
    removalInert() {
      const text = COPY.inert;
      endRemoval(text);
      return { kind: "inert", text };
    },
    removalComplete(message) {
      const copy = outcomeTextWith("complete", message);
      return { kind: "complete", message, ...copy };
    },
    removalPartial(message) {
      const text = removalPartialText(message);
      endRemoval(text);
      return { kind: "partial", message, text };
    },
    removalCancelled() {
      const text = COPY.cancelled;
      endRemoval(text);
      return { kind: "cancelled", text };
    },
    overrideRemoved(message) {
      const copy = outcomeTextWith("removed", message);
      return { kind: "removed", message, ...copy };
    },
    dismissRemoval() { removal = undefined; },
    disconnected() {
      const open = saving;
      saving = undefined;
      const draft = open?.draft;
      if (draft !== undefined) draft.saving = false;
      if (removal?.state.at === "waiting") removal.state = { at: "done", text: COPY.lost };
      return draft;
    },
  };
}
