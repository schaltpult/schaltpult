// Managing agent definitions, the same in every client of the standalone
// server: what a form saves, which revision it replaces, and the words for
// what the server answered. Clients keep only their form and its controls.
//
// Copy boundary: host-neutral view copy (labels, headings, sentences composed
// into a view) lives in src/presentation/*Copy.ts; copy that becomes a message
// center entry (severity/lifetime/dismissible) lives in the messages catalog.

import {
  agentDefinitionFromForm, agentDefinitionToManagementForm, MANAGEMENT_FORM_CAPABILITIES, validateLiteralAgentForm, type ManagementFormValues,
} from "../discovery/agentConfig.js";
import type { AdvertisedSessionOption } from "../domain/acpProjection.js";
import type { AgentProtocol } from "../domain/agentProtocol.js";
import type { AgentDefinition } from "../connection/spawnTypes.js";
import type { EffectiveAgentDefinition } from "../discovery/catalog.js";
import type { AgentRemovalPlan, RevokeFailure, ServerFrameOf } from "../wire/standaloneFrames.js";
import { COMMAND_COPY } from "./commandCopy.js";
import { SCOPE_LABELS } from "./scopeLabels.js";

export type AgentScope = "global" | "project";

export type { AgentDefinition, AgentRemovalPlan };
export type ConfigurationEntry = EffectiveAgentDefinition;

export type ConfigurationFacts = {
  revision: string;
  entries: ConfigurationEntry[];
  storeState?: "ready" | "error";
  diagnostics?: string[];
  /** Each agent's last advertised session options for the hidden-options checkboxes. */
  advertisedOptions?: Record<string, AdvertisedSessionOption[]>;
};

/** The revision a save replaces, per layer; null creates the entry there. */
export type LayerRevisions = { global: string | null; project: string | null };

/** How this client calls the others: the browser has tabs. */
type OtherClient = "another tab" | "another client";

export const agentProtocolLabel = (protocol: AgentProtocol | undefined): string =>
  protocol === "v2" ? "ACP v2" : protocol === "auto" ? "Auto" : "ACP v1";

export const PROTOCOL_HINT = "Auto tries ACP v2 and reconnects with ACP v1 when the agent only speaks v1.";
export const SCOPE_HINT = "Global definitions apply to every project; a project override wins for this project.";

/** The confirm label and the sentence of the agent-removal confirmation
 *  (the panel's pinned card and its native modal say the same). */
export const REMOVE_AGENT_LABEL = COMMAND_COPY["agents.removeDefinition"].short;
export function removalConfirmText(agentName: string, liveChats: number): string {
  return liveChats > 0
    ? `Removing ${agentName} stops its ${liveChats} running chat${liveChats === 1 ? "" : "s"}.`
    : `Remove agent ${agentName}?`;
}

const envSuffix = (count: number): string => count > 0 ? `, ${count} environment value(s)` : "";
const hiddenOptionCountSuffix = (hidden: readonly string[] | undefined): string =>
  hidden !== undefined && hidden.length > 0 ? `, ${hidden.length} hidden option(s)` : "";

/** One definition in one line; environment values are only counted. */
export function definitionSummary(definition: AgentDefinition): string {
  const env = definition.env === undefined ? "" : `, ${Object.keys(definition.env).length} environment value(s)`;
  return `${definition.command} — ${(definition.args ?? []).length} argument(s)${env}, ${agentProtocolLabel(definition.protocol)}${hiddenOptionCountSuffix(definition.hiddenOptions)}`;
}

// --- The form --------------------------------------------------------------

export function readEnvironment(rows: readonly { readonly key: string; readonly value: string }[]): { env: Record<string, string>; error?: string } {
  // Own keys must survive verbatim, including "__proto__".
  const env: Record<string, string> = Object.create(null) as Record<string, string>;
  for (const { key, value } of rows) {
    if (key.length === 0) return { env, error: "Environment keys must not be empty" };
    if (Object.prototype.hasOwnProperty.call(env, key)) return { env, error: `Duplicate environment key "${key}"` };
    env[key] = value;
  }
  return { env };
}

/** Why the form cannot be saved. */
export function formProblem(values: ManagementFormValues, envProblem?: string): string | undefined {
  if (envProblem !== undefined) return envProblem;
  const verdict = validateLiteralAgentForm(values);
  return verdict.ok ? undefined : Object.values(verdict.errors).filter(Boolean).join("; ");
}

export const revisionsOf = (entry: ConfigurationEntry | undefined): LayerRevisions => ({
  global: entry?.layers.global?.revision ?? null,
  project: entry?.layers.project?.revision ?? null,
});

export const agentDefinitionFromValues = (values: ManagementFormValues): AgentDefinition =>
  agentDefinitionFromForm(values, MANAGEMENT_FORM_CAPABILITIES);

/** Creation in the target layer is `null`; an edit compares against that
 * layer's own revision (never the effective entry of another layer). */
export const saveCommand = (values: ManagementFormValues, scope: AgentScope, expectedRevision: string | null) => ({
  command: "configuration/agent-definition-save", scope, name: values.name, agentDefinition: agentDefinitionFromValues(values), expectedRevision,
} as const);

export const removeOverrideCommand = (name: string, expectedRevision: string) => ({
  command: "configuration/agent-definition-remove", scope: "project", name, expectedRevision,
} as const);

export const removalPlanCommand = (name: string) => ({
  command: "configuration/agent-remove-plan", name, scope: "global",
} as const);

export const confirmRemovalCommand = (name: string) => ({
  command: "configuration/agent-remove-confirm", name,
} as const);

export const cancelRemovalCommand = () => ({ command: "configuration/agent-remove-cancel" } as const);

const keepsOverride = (scope: AgentScope, entry: ConfigurationEntry | undefined): boolean => scope === "global" && entry?.layers.project !== undefined;

/** The scope in running text after "for": "for all projects" / "for this project only". */
export function scopeWord(scope: AgentScope): string {
  return scope === "project" ? "this project only" : "all projects";
}

export function savePreview(values: ManagementFormValues, scope: AgentScope, existing: ConfigurationEntry | undefined): string {
  // A global save still resolves to a project override when one exists.
  const effective = scope === "project" ? SCOPE_LABELS.project : keepsOverride(scope, existing) ? `${SCOPE_LABELS.project} (project override wins)` : SCOPE_LABELS.global;
  return `Will save a ${SCOPE_LABELS[scope]} agent definition: ${values.command || "(no command yet)"}, ${agentProtocolLabel(values.protocol)}, ${values.args.length} argument(s)${envSuffix(Object.keys(values.env).length)}${hiddenOptionCountSuffix(values.hiddenOptions)}. Effective after save: ${effective}.`;
}

// --- What the server said --------------------------------------------------

/** The answer to `configuration/read`. */
export function managementFacts(message: ServerFrameOf<"configuration/management">): ConfigurationFacts {
  return { revision: message.revision, entries: message.entries, storeState: message.store?.state ?? "ready", diagnostics: message.diagnostics ?? [] };
}

/** An unreadable store or skipped raw records are never silent. */
export function storeNotice(facts: ConfigurationFacts | undefined): { state: "error" | "skipped"; text: string } | undefined {
  const diagnostics = facts?.diagnostics ?? [];
  if (facts?.storeState === "error") {
    return { state: "error", text: `Configuration files could not be read${diagnostics.length > 0 ? `: ${diagnostics.join("; ")}` : "."} Writes are refused until they are fixed.` };
  }
  return diagnostics.length === 0 ? undefined : { state: "skipped", text: `Some stored agent definitions were skipped: ${diagnostics.join("; ")}.` };
}

/** A save or removal that met another revision than the one the user saw. */
export type Rejection = {
  readonly operation: "save" | "remove";
  readonly name: string;
  readonly scope: AgentScope;
  readonly revision: string | null;
  readonly current: AgentDefinition | null;
  readonly heading: string;
  readonly detail: string;
};

export type RejectedFrame = ServerFrameOf<"configuration/rejected">;

export function rejectionOf(message: RejectedFrame, other: OtherClient, canAdopt: boolean): Rejection {
  const { operation, name, scope, entryRevision: revision, current } = message;
  const shown = revision ?? "(no revision)";
  const projection = current === null ? undefined : agentDefinitionToManagementForm(current);
  const detail = projection?.ok
    ? `Current in ${SCOPE_LABELS[scope]}: ${projection.values.command} — ${projection.values.args.length} argument(s)${envSuffix(Object.keys(projection.values.env).length)}${hiddenOptionCountSuffix(projection.values.hiddenOptions)} (revision ${shown}).`
    : current === null ? `Current: this entry no longer exists (revision ${shown}).`
      : `Current: the stored entry cannot be shown in the structured form (revision ${shown}).${canAdopt ? " Use current to adopt it." : ""}`;
  return {
    operation, name, scope, revision, current, detail,
    heading: `This entry changed in ${other}. Nothing was ${operation === "remove" ? "removed" : canAdopt ? "written" : "saved"}.`,
  };
}

/** The revisions after the user took over the current value of a conflict. */
export const adoptedRevisions = (before: LayerRevisions, rejection: Rejection): LayerRevisions =>
  rejection.revision === null ? before : { ...before, [rejection.scope]: rejection.revision };

type RemovalPlanText = { readonly title: string; readonly scope: string; readonly affected: string; readonly reveals: string };

export function removalPlanText(plan: AgentRemovalPlan, nameOf: (projectId: string) => string = id => id): RemovalPlanText {
  const live = plan.affected.reduce((sum, group) => sum + group.chatIds.length, 0);
  const groups = plan.affected.filter(group => group.chatIds.length > 0).map(group => `${nameOf(group.projectId)} (${group.chatIds.length})`);
  return {
    title: `Remove ${plan.name} (${SCOPE_LABELS[plan.scope]})?`,
    scope: plan.scope === "project"
      ? "Only this project's override is deleted. Every live process keeps running."
      : "Only projects inheriting the Global agent definition are affected; projects with their own override keep running.",
    affected: live === 0 ? "No live chats will be stopped." : `${live} live chat(s) will be stopped: ${groups.join(", ")}.`,
    reveals: `After removal this name reveals ${plan.reveals === "global" ? "the Global agent definition" : "nothing (no definition remains)"}.`,
  };
}

/** A partial outcome names what actually happened — never a rollback claim. */
export function removalPartialText({ stage, survivors, reason, name }: ServerFrameOf<"configuration/removal-partial">): string {
  return stage === "retirement"
    ? `Removal stopped: ${survivors.length} chat(s) could not be retired (${survivors.join(", ")}; ${reason}). ${name} was not removed and consent was kept.`
    : `Processes were stopped but ${name} was not removed (${reason}). The entry is still stored — nothing was rolled back.`;
}

export type OutcomeText = { readonly text: string; readonly result: string };

export function savedText({ name, scope }: ServerFrameOf<"configuration/saved">, existing: ConfigurationEntry | undefined): OutcomeText {
  return {
    text: `Saved ${name} for ${scopeWord(scope)}.${keepsOverride(scope, existing) ? ` This project keeps its own ${name}.` : ""}`,
    result: "saved",
  };
}

/** A refusal that is no conflict; undefined for one the user has to resolve. */
export function refusedText({ reason, diagnostic }: RejectedFrame): OutcomeText | undefined {
  if (reason === "stale" || reason === "not-found") return undefined;
  return { text: `Refused: ${reason}${diagnostic === undefined ? "" : ` (${diagnostic})`}.`, result: "refused" };
}

const namesOf = (failures: readonly RevokeFailure[] | undefined, nameOf: (projectId: string) => string): string[] =>
  (failures ?? []).map(failure => nameOf(failure.projectId));

const REAPPEARS = "it may reappear after restart; retry.";

export function removalCompleteText(message: ServerFrameOf<"configuration/removal-complete">, nameOf: (projectId: string) => string = id => id): OutcomeText {
  const failures = namesOf(message.revokeFailures, nameOf);
  const done = `Removed ${message.name}. ${message.closed.length} chat(s) stopped`;
  return failures.length === 0 ? { text: `${done}.`, result: "removed" }
    : { text: `${done}, but consent could not be saved for ${failures.join(", ")} — ${REAPPEARS}`, result: "partial" };
}

export function overrideRemovedText(message: ServerFrameOf<"configuration/removed">, nameOf: (projectId: string) => string = id => id): OutcomeText {
  const failures = namesOf(message.revokeFailures, nameOf);
  const done = `Removed the ${message.name} override`;
  if (failures.length > 0 || !message.grantsRevoked) {
    return { text: `${done}, but consent could not be saved for ${failures.length > 0 ? failures.join(", ") : "this project"} — ${REAPPEARS}`, result: "partial" };
  }
  return { text: message.revealed === "global" ? `${done} — Global is effective again.` : `${done}.`, result: "removed" };
}

export const AGENT_MANAGEMENT_COPY = {
  title: COMMAND_COPY["panel.agentDefinitions"].label,
  add: COMMAND_COPY["agents.addDefinition"].short,
  save: "Save agent",
  cancel: "Cancel",
  empty: "No agents.",
  loading: "Loading agents…",
  saving: "Saving…",
  laterEdits: "Your later edits are not saved yet.",
  rawRefused: "Not saved — the raw JSON was refused.",
  rawAndForm: "Not saved — both the form and the raw JSON were edited. Apply the raw JSON to use it, or empty it to keep the form.",
  removing: "Removing…",
  preparing: "Preparing removal…",
  gone: "This agent definition no longer exists — the draft was discarded.",
  useCurrent: "Use current",
  applyMine: "Apply mine with current revision",
  usingCurrent: "Using the current value.",
  confirmRemoval: "Confirm removal",
  confirmRenewed: "Confirm renewed removal",
  renewed: "The affected set changed — review the renewed plan. Nothing was stopped.",
  cancelled: "Removal cancelled.",
  notRemovable: (name: string): string => `Refused: ${name} has no removable entry.`,
  inert: "Nothing to confirm — the removal plan is no longer pending.",
  retryRemoval: "Retry removal with the current revision",
  changed: (other: OtherClient): string => `Configuration changed in ${other}. Your edits are kept.`,
  lost: "The connection was lost before the server answered. Look at the list to see whether it was changed.",
} as const;
