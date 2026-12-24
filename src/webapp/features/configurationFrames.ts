// Configuration frame handlers and advertised-options parsing. The pending
// editor/use-current flags live in one shared record so every writer and the
// frame answers read the same state.

import type { AdvertisedSessionOption } from "../../domain/acpProjection.js";
import {
  AGENT_MANAGEMENT_COPY as COPY, managementFacts, overrideRemovedText, refusedText, removalCompleteText, savedText,
  type AgentRemovalPlan, type ConfigurationEntry, type ConfigurationFacts, type OutcomeText,
} from "../../presentation/agentManagement.js";
import type { ConfigurationViewState } from "./configurationView.js";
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
  currentConfigurationFacts(): ConfigurationFacts | undefined;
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
};

/** Frames by `t`; each frame type has exactly one handler. */
export function createConfigurationFrameHandlers(port: ConfigurationFramesCtx): ReadonlyMap<string, (message: Record<string, unknown>) => void> {
  const {
    ctx, configurationFacts, state, pending: pendingState, rememberManagementEntries, renderConfigurationList,
    openConfigurationEditor, useCurrentConfigurationValue, closeConfigurationForm, setConfigurationStatus,
    showConfigurationChangedNotice, updateConfigurationPreview, renderRejectedRemoval,
    renderConfigurationConflict, renderRemovalPlan, hideRemovalPlan, renderRemovalPartial,
    refreshConfiguration, currentConfigurationFacts,
  } = port;

  const show = ({ text, result }: OutcomeText): void => setConfigurationStatus(text, result);

  return new Map<string, (message: Record<string, unknown>) => void>([
    ["configuration/management", (message) => {
      const selection = ctx.session.selection;
      const projectId = typeof message.projectId === "string" ? message.projectId : GLOBAL_FACTS_KEY;
      const facts = managementFacts(message);
      const { entries } = facts;
      const advertisedOptions = parseAdvertisedOptions(message.advertisedOptions);
      rememberManagementEntries(projectId, entries);
      configurationFacts.set(projectId, { ...facts, ...(advertisedOptions !== undefined ? { advertisedOptions } : {}) });
      const isCurrent = selection.kind === "present" ? projectId === selection.projectId : projectId === GLOBAL_FACTS_KEY;
      if (isCurrent) {
        renderConfigurationList();
        if (pendingState.editorOpen !== undefined) {
          const pending = pendingState.editorOpen;
          pendingState.editorOpen = undefined;
          const entry = entries.find(candidate => candidate.name === pending.name);
          if (entry === undefined) {
            closeConfigurationForm();
            setConfigurationStatus(COPY.gone, "refused");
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
      show(savedText(message, currentConfigurationFacts()?.entries.find(entry => entry.name === message.name)));
      closeConfigurationForm();
      void refreshConfiguration();
      ctx.refreshLauncher();
      return;
    }],
    ["configuration/rejected", (message) => {
      const refused = refusedText(message);
      if (refused !== undefined) return show(refused);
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
      setConfigurationStatus(COPY.renewed, "renewed");
      return;
    }],
    ["configuration/removal-refused", (message) => {
      hideRemovalPlan();
      const name = typeof message.name === "string" ? message.name : "this agent";

      setConfigurationStatus(COPY.notRemovable(name), "refused");
      return;
    }],
    ["configuration/removal-complete", (message) => {
      hideRemovalPlan();
      show(removalCompleteText(message));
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
      setConfigurationStatus(COPY.inert, "inert");
      return;
    }],
    ["configuration/removal-cancelled", () => {
      hideRemovalPlan();
      setConfigurationStatus("Removal cancelled.", "cancelled");
      return;
    }],
    ["configuration/removed", (message) => {
      hideRemovalPlan();
      show(overrideRemovedText(message));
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
