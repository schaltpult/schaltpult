// Configuration frame handlers and advertised-options parsing. The pending
// editor/use-current flags live in one shared record so every writer and the
// frame answers read the same state.

import type { AdvertisedSessionOption } from "../../domain/acpProjection.js";
import type { ConfigurationEntry, AgentRemovalPlan, ConfigurationFacts, ConfigurationViewState } from "./configurationView.js";
import type { ViewSessionState } from "../../client/viewSessionState.js";
import { GLOBAL_FACTS_KEY } from "../globalFacts.js";
import { isObjectLike } from "../../util/guards.js";
import { MISSING_AGENT_DEFINITION_HINT, missingAgentDefinitionSentence } from "../../messages/missingAgentDefinition.js";

export type ConfigurationPendingState = {
  editorOpen: { name: string; raw: boolean } | undefined;
  useCurrent: boolean;
};

/** Reads the advertised session options per agent; empty results are omitted. */
export function parseAdvertisedOptions(raw: unknown): Record<string, AdvertisedSessionOption[]> | undefined {
  if (!isObjectLike(raw)) return undefined;
  const out: Record<string, AdvertisedSessionOption[]> = {};
  for (const [agentName, value] of Object.entries(raw)) {
    if (!Array.isArray(value)) continue;
    const options: AdvertisedSessionOption[] = [];
    for (const entry of value) {
      if (!isObjectLike(entry) || typeof entry.id !== "string" || typeof entry.name !== "string") continue;
      options.push({ id: entry.id, name: entry.name });
    }
    if (options.length > 0) out[agentName] = options;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export type ConfigurationFramesCtx = {
  readonly ctx: {
    readonly session: Pick<ViewSessionState, "selection">;
    refreshLauncher(): void;
    showRefusal(reason: string): void;
  };
  readonly configurationFacts: Map<string, ConfigurationFacts>;
  readonly state: ConfigurationViewState;
  readonly pending: ConfigurationPendingState;
  rememberManagementEntries(projectId: string, entries: ConfigurationEntry[]): void;
  renderConfigurationList(): void;
  openConfigurationEditor(entry?: ConfigurationEntry, raw?: boolean): void;
  useCurrentConfigurationValue(): void;
  closeConfigurationForm(): void;
  setConfigurationStatus(text: string, result: string): void;
  showConfigurationChangedNotice(): void;
  updateConfigurationPreview(): void;
  renderRejectedRemoval(message: Record<string, unknown>): void;
  renderConfigurationConflict(message: Record<string, unknown>): void;
  renderRemovalPlan(plan: AgentRemovalPlan, renewed: boolean): void;
  hideRemovalPlan(): void;
  renderRemovalPartial(message: Record<string, unknown>): void;
  refreshConfiguration(): Promise<void>;
  revokeFailureProjects(message: Record<string, unknown>): string[];
};

/** Frames by `t`; each frame type has exactly one handler. */
export function createConfigurationFrameHandlers(port: ConfigurationFramesCtx): ReadonlyMap<string, (message: Record<string, unknown>) => void> {
  const {
    ctx, configurationFacts, state, pending: pendingState, rememberManagementEntries, renderConfigurationList,
    openConfigurationEditor, useCurrentConfigurationValue, closeConfigurationForm, setConfigurationStatus,
    showConfigurationChangedNotice, updateConfigurationPreview, renderRejectedRemoval,
    renderConfigurationConflict, renderRemovalPlan, hideRemovalPlan, renderRemovalPartial,
    refreshConfiguration, revokeFailureProjects,
  } = port;

  return new Map<string, (message: Record<string, unknown>) => void>([
    ["configuration/management", (message) => {
      const selection = ctx.session.selection;
      const projectId = typeof message.projectId === "string" ? message.projectId : GLOBAL_FACTS_KEY;
      const entries = Array.isArray(message.entries) ? message.entries as ConfigurationEntry[] : [];
      const diagnostics = Array.isArray(message.diagnostics) ? message.diagnostics.filter((line): line is string => typeof line === "string") : [];
      const store = isObjectLike(message.store) ? message.store : undefined;
      const advertisedOptions = parseAdvertisedOptions(message.advertisedOptions);
      rememberManagementEntries(projectId, entries);
      configurationFacts.set(projectId, {
        revision: typeof message.revision === "string" ? message.revision : "",
        entries,
        storeState: store?.state === "error" ? "error" : "ready",
        diagnostics,
        ...(advertisedOptions !== undefined ? { advertisedOptions } : {}),
      });
      const isCurrent = selection.kind === "present" ? projectId === selection.projectId : projectId === GLOBAL_FACTS_KEY;
      if (isCurrent) {
        renderConfigurationList();
        if (pendingState.editorOpen !== undefined) {
          const pending = pendingState.editorOpen;
          pendingState.editorOpen = undefined;
          const entry = entries.find(candidate => candidate.name === pending.name);
          if (entry === undefined) {
            closeConfigurationForm();
            setConfigurationStatus("This agent definition no longer exists — the draft was discarded.", "refused");
          } else {
            openConfigurationEditor(entry, pending.raw);
          }
        } else if (pendingState.useCurrent) {
          pendingState.useCurrent = false;
          useCurrentConfigurationValue();
        }
      }
      return;
    }],
    ["configuration/effective", (message) => {
      const selection = ctx.session.selection;
      const projectId = message.projectId;
      if (typeof projectId !== "string") return;
      // Per-project keying: another project's snapshot never rewrites this
      // project's overrides or the open form.
      if (selection.kind === "present" && projectId !== selection.projectId) return;
      const entries = Array.isArray(message.entries) ? message.entries as ConfigurationEntry[] : [];
      const existing = configurationFacts.get(projectId);
      const advertisedOptions = parseAdvertisedOptions(message.advertisedOptions);
      configurationFacts.set(projectId, {
        revision: typeof message.revision === "string" ? message.revision : "",
        entries,
        storeState: existing?.storeState,
        diagnostics: existing?.diagnostics,
        ...(advertisedOptions !== undefined ? { advertisedOptions } : {}),
      });
      renderConfigurationList();
      if (selection.kind === "present" && projectId === selection.projectId) ctx.refreshLauncher();
      if (state.configurationDraft !== undefined) {
        // Facts update only — never re-render or replace an open form.
        if (state.configurationDraft.dirty) showConfigurationChangedNotice();
        else updateConfigurationPreview();
      }
      return;
    }],
    ["configuration/saved", (message) => {
      const name = typeof message.name === "string" ? message.name : "";
      setConfigurationStatus(name.length > 0 ? `Saved ${name}.` : "Saved.", "saved");
      closeConfigurationForm();
      void refreshConfiguration();
      ctx.refreshLauncher();
      return;
    }],
    ["configuration/rejected", (message) => {
      const reason = typeof message.reason === "string" ? message.reason : "rejected";
      if (reason !== "stale" && reason !== "not-found") {
        const diagnostic = typeof message.diagnostic === "string" ? ` (${message.diagnostic})` : "";
        setConfigurationStatus(`Refused: ${reason}${diagnostic}.`, "refused");
        return;
      }
      if (message.operation === "remove" || state.configurationDraft === undefined) {
        renderRejectedRemoval(message);
        setConfigurationStatus(message.operation === "remove" ? "Not removed — the entry changed in another tab." : "Not saved — the entry changed in another tab.", "stale");
      } else {
        renderConfigurationConflict(message);
        setConfigurationStatus("Not saved — the entry changed in another tab.", "stale");
      }
      return;
    }],
    ["configuration/removal-plan", (message) => {
      const plan = message.plan as AgentRemovalPlan | undefined;
      if (plan === undefined || typeof plan.name !== "string") return;
      renderRemovalPlan(plan, false);
      setConfigurationStatus("Review the removal scope, then confirm.", "planned");
      return;
    }],
    ["configuration/removal-renewed", (message) => {
      const plan = message.plan as AgentRemovalPlan | undefined;
      if (plan === undefined || typeof plan.name !== "string") return;
      renderRemovalPlan(plan, true);
      setConfigurationStatus("The affected set changed — review the renewed plan. Nothing was stopped.", "renewed");
      return;
    }],
    ["configuration/removal-refused", (message) => {
      hideRemovalPlan();
      const name = typeof message.name === "string" ? message.name : "this agent";
      const text = `Refused: ${name} has no removable entry.`;
      setConfigurationStatus(text, "refused");
      return;
    }],
    ["configuration/removal-complete", (message) => {
      hideRemovalPlan();
      const name = typeof message.name === "string" ? message.name : "";
      const closed = Array.isArray(message.closed) ? message.closed.length : 0;
      const failures = revokeFailureProjects(message);
      if (failures.length > 0) {
        setConfigurationStatus(`Removed ${name}. ${closed} chat(s) stopped, but consent could not be saved for ${failures.join(", ")} — it may reappear after restart; retry.`, "partial");
      } else {
        setConfigurationStatus(`Removed ${name}. ${closed} chat(s) stopped.`, "removed");
      }
      void refreshConfiguration();
      ctx.refreshLauncher();
      return;
    }],
    ["configuration/removal-partial", (message) => {
      renderRemovalPartial(message);
      setConfigurationStatus("Removal incomplete — see the outcome.", "partial");
      return;
    }],
    ["configuration/removal-inert", () => {
      hideRemovalPlan();
      setConfigurationStatus("Nothing to confirm — the removal plan is no longer pending.", "inert");
      return;
    }],
    ["configuration/removal-cancelled", () => {
      hideRemovalPlan();
      setConfigurationStatus("Removal cancelled.", "cancelled");
      return;
    }],
    ["configuration/removed", (message) => {
      hideRemovalPlan();
      const name = typeof message.name === "string" ? message.name : "";
      const revealed = message.revealed === "global" ? "Global" : null;
      const failures = revokeFailureProjects(message);
      if (failures.length > 0 || message.grantsRevoked === false) {
        const targets = failures.length > 0 ? failures.join(", ") : "this project";
        setConfigurationStatus(`Removed the ${name} override, but consent could not be saved for ${targets} — it may reappear after restart; retry.`, "partial");
      } else {
        setConfigurationStatus(revealed === null ? `Removed the ${name} override.` : `Removed the ${name} override — ${revealed} is effective again.`, "removed");
      }
      void refreshConfiguration();
      ctx.refreshLauncher();
      return;
    }],
    ["configuration/missing-agent-definition", (message) => {
      // A stale launch click names the removed agent definition
      // and points at the management surface; nothing spawns.
      const name = typeof message.name === "string" ? message.name : "this agent definition";
      const hint = typeof message.hint === "string" ? message.hint : MISSING_AGENT_DEFINITION_HINT;
      ctx.showRefusal(missingAgentDefinitionSentence(name, hint));
      return;
    }],
  ]);
}
