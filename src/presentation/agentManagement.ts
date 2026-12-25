// Managing agent definitions, the same in every client of the standalone
// server: what a form saves, which revision it replaces, and the words for
// what the server answered. Clients keep only their form and its controls.

import {
  agentDefinitionFromForm, agentDefinitionToManagementForm, MANAGEMENT_FORM_CAPABILITIES, validateLiteralAgentForm, type ManagementFormValues,
} from "../discovery/agentConfig.js";
import type { AdvertisedSessionOption } from "../domain/acpProjection.js";
import type { AgentProtocol } from "../domain/agentProtocol.js";
import { isObjectLike } from "../util/guards.js";

export type AgentScope = "global" | "project";

export type AgentDefinition = {
  command: string;
  args?: string[];
  env?: Record<string, string>;
  displayName?: string;
  protocol?: AgentProtocol;
  hiddenOptions?: string[];
};

export type ConfigurationLayer = { agentDefinition: AgentDefinition; revision: string };

export type ConfigurationEntry = {
  name: string;
  scope: AgentScope;
  entryRevision: string;
  agentDefinition: AgentDefinition;
  layers: { global?: ConfigurationLayer; project?: ConfigurationLayer };
};

export type ConfigurationFacts = {
  revision: string;
  entries: ConfigurationEntry[];
  storeState?: "ready" | "error";
  diagnostics?: string[];
  /** Each agent's last advertised session options for the hidden-options checkboxes. */
  advertisedOptions?: Record<string, AdvertisedSessionOption[]>;
};

/** The plan the user is confirming — scope, affected set, revealed layer. */
export type AgentRemovalPlan = {
  name: string;
  scope: AgentScope;
  projectId?: string;
  entryRevision: string;
  revision: string;
  affected: Array<{ projectId: string; chatIds: string[] }>;
  reveals: "global" | "none";
};

/** The revision a save replaces, per layer; null creates the entry there. */
export type LayerRevisions = { global: string | null; project: string | null };

/** How this client calls the others: the browser has tabs. */
export type OtherClient = "another tab" | "another client";

export const agentProtocolLabel = (protocol: AgentProtocol | undefined): string =>
  protocol === "v2" ? "ACP v2" : protocol === "auto" ? "Auto" : "ACP v1";

export const PROTOCOL_HINT = "Auto tries ACP v2 and reconnects with ACP v1 when the agent only speaks v1.";
export const SCOPE_HINT = "Global definitions apply to every project; a project override wins for this project.";

const envSuffix = (count: number): string => count > 0 ? `, ${count} environment value(s)` : "";
export const hiddenOptionCountSuffix = (hidden: readonly string[] | undefined): string =>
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

const keepsOverride = (scope: AgentScope, entry: ConfigurationEntry | undefined): boolean => scope === "global" && entry?.layers.project !== undefined;

export function savePreview(values: ManagementFormValues, scope: AgentScope, existing: ConfigurationEntry | undefined): string {
  // A global save still resolves to a project override when one exists.
  const effective = scope === "project" ? "This project" : keepsOverride(scope, existing) ? "This project (project override wins)" : "Global";
  return `Will save a ${scope === "project" ? "This project" : "Global"} agent definition: ${values.command || "(no command yet)"}, ${agentProtocolLabel(values.protocol)}, ${values.args.length} argument(s)${envSuffix(Object.keys(values.env).length)}${hiddenOptionCountSuffix(values.hiddenOptions)}. Effective after save: ${effective}.`;
}

// --- What the server said --------------------------------------------------

const textOf = (value: unknown): string => typeof value === "string" ? value : "";
const linesOf = (value: unknown): string[] => Array.isArray(value) ? value.filter((line): line is string => typeof line === "string") : [];

/** The answer to `configuration/read`. */
export function managementFacts(message: Record<string, unknown>): ConfigurationFacts {
  return {
    revision: textOf(message.revision),
    entries: Array.isArray(message.entries) ? message.entries as ConfigurationEntry[] : [],
    storeState: isObjectLike(message.store) && message.store.state === "error" ? "error" : "ready",
    diagnostics: linesOf(message.diagnostics),
  };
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

export function rejectionOf(message: Record<string, unknown>, other: OtherClient, canAdopt: boolean): Rejection {
  const scope = message.scope === "project" ? "project" : "global";
  const revision = typeof message.entryRevision === "string" ? message.entryRevision : null;
  const current = (message.current ?? null) as AgentDefinition | null;
  const operation = message.operation === "remove" ? "remove" : "save";
  const shown = revision ?? "(no revision)";
  const projection = current === null ? undefined : agentDefinitionToManagementForm(current);
  const detail = projection?.ok
    ? `Current in ${scope === "project" ? "This project" : "Global"}: ${projection.values.command} — ${projection.values.args.length} argument(s)${envSuffix(Object.keys(projection.values.env).length)}${hiddenOptionCountSuffix(projection.values.hiddenOptions)} (revision ${shown}).`
    : current === null ? `Current: this entry no longer exists (revision ${shown}).`
      : `Current: the stored entry cannot be shown in the structured form (revision ${shown}).${canAdopt ? " Use current to adopt it." : ""}`;
  return {
    operation, scope, revision, current, detail, name: textOf(message.name) || "This entry",
    heading: `This entry changed in ${other}. Nothing was ${operation === "remove" ? "removed" : canAdopt ? "written" : "saved"}.`,
  };
}

/** The revisions after the user took over the current value of a conflict. */
export const adoptedRevisions = (before: LayerRevisions, rejection: Rejection): LayerRevisions =>
  rejection.revision === null ? before : { ...before, [rejection.scope]: rejection.revision };

export type RemovalPlanText = { readonly title: string; readonly scope: string; readonly affected: string; readonly reveals: string };

export function removalPlanText(plan: AgentRemovalPlan, nameOf: (projectId: string) => string = id => id): RemovalPlanText {
  const live = plan.affected.reduce((sum, group) => sum + group.chatIds.length, 0);
  const groups = plan.affected.filter(group => group.chatIds.length > 0).map(group => `${nameOf(group.projectId)} (${group.chatIds.length})`);
  return {
    title: `Remove ${plan.name} (${plan.scope === "project" ? "This project" : "Global"})?`,
    scope: plan.scope === "project"
      ? "Only this project's override is deleted. Every live process keeps running."
      : "Only projects inheriting the Global agent definition are affected; projects with their own override keep running.",
    affected: live === 0 ? "No live chats will be stopped." : `${live} live chat(s) will be stopped: ${groups.join(", ")}.`,
    reveals: `After removal this name reveals ${plan.reveals === "global" ? "the Global agent definition" : "nothing (no definition remains)"}.`,
  };
}

/** A partial outcome names what actually happened — never a rollback claim. */
export function removalPartialText(message: Record<string, unknown>): string {
  const survivors = linesOf(message.survivors);
  const reason = textOf(message.reason);
  const name = textOf(message.name);
  return message.stage === "retirement"
    ? `Removal stopped: ${survivors.length} chat(s) could not be retired (${survivors.join(", ")}; ${reason}). ${name} was not removed and consent was kept.`
    : `Processes were stopped but ${name} was not removed (${reason}). The entry is still stored — nothing was rolled back.`;
}

export type OutcomeText = { readonly text: string; readonly result: string };

export function savedText(message: Record<string, unknown>, existing: ConfigurationEntry | undefined): OutcomeText {
  const name = textOf(message.name);
  const scope = message.scope === "global" ? "global" : "project";
  return {
    text: `Saved ${name} ${scope === "global" ? "for all projects" : "for this project only"}.${keepsOverride(scope, existing) ? ` This project keeps its own ${name}.` : ""}`,
    result: "saved",
  };
}

/** A refusal that is no conflict; undefined for one the user has to resolve. */
export function refusedText(message: Record<string, unknown>): OutcomeText | undefined {
  const reason = textOf(message.reason) || "rejected";
  if (reason === "stale" || reason === "not-found") return undefined;
  return { text: `Refused: ${reason}${typeof message.diagnostic === "string" ? ` (${message.diagnostic})` : ""}.`, result: "refused" };
}

/** The projects whose durable grant write failed, if any. */
function revokeFailures(message: Record<string, unknown>, nameOf: (projectId: string) => string): string[] {
  if (!Array.isArray(message.revokeFailures)) return [];
  return message.revokeFailures.flatMap(entry => isObjectLike(entry) && typeof entry.projectId === "string" ? [nameOf(entry.projectId)] : []);
}

const REAPPEARS = "it may reappear after restart; retry.";

export function removalCompleteText(message: Record<string, unknown>, nameOf: (projectId: string) => string = id => id): OutcomeText {
  const failures = revokeFailures(message, nameOf);
  const done = `Removed ${textOf(message.name)}. ${Array.isArray(message.closed) ? message.closed.length : 0} chat(s) stopped`;
  return failures.length === 0 ? { text: `${done}.`, result: "removed" }
    : { text: `${done}, but consent could not be saved for ${failures.join(", ")} — ${REAPPEARS}`, result: "partial" };
}

export function overrideRemovedText(message: Record<string, unknown>, nameOf: (projectId: string) => string = id => id): OutcomeText {
  const failures = revokeFailures(message, nameOf);
  const done = `Removed the ${textOf(message.name)} override`;
  if (failures.length > 0 || message.grantsRevoked === false) {
    return { text: `${done}, but consent could not be saved for ${failures.length > 0 ? failures.join(", ") : "this project"} — ${REAPPEARS}`, result: "partial" };
  }
  return { text: message.revealed === "global" ? `${done} — Global is effective again.` : `${done}.`, result: "removed" };
}

export const AGENT_MANAGEMENT_COPY = {
  title: "Agent definitions",
  add: "Add agent",
  save: "Save agent",
  cancel: "Cancel",
  empty: "No agents.",
  loading: "Loading agents…",
  saving: "Saving…",
  removing: "Removing…",
  preparing: "Preparing removal…",
  gone: "This agent definition no longer exists — the draft was discarded.",
  useCurrent: "Use current",
  applyMine: "Apply mine with current revision",
  usingCurrent: "Using the current value.",
  confirmRemoval: "Confirm removal",
  confirmRenewed: "Confirm renewed removal",
  renewed: "The affected set changed — review the renewed plan. Nothing was stopped.",
  notRemovable: (name: string): string => `Refused: ${name} has no removable entry.`,
  inert: "Nothing to confirm — the removal plan is no longer pending.",
  retryRemoval: "Retry removal with the current revision",
  changed: (other: OtherClient): string => `Configuration changed in ${other}. Your edits are kept.`,
  lost: "The connection was lost before the server answered. Look at the list to see whether it was changed.",
} as const;
