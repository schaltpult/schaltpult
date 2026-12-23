// The agent-management drawer's renderers, out of configurationFeature.ts (Q-12). The
// moved bodies are the pre-split text; the drawer elements, the shared draft/plan
// state and the controller callbacks they used as closure names arrive as `deps`.

import type { AgentProtocol } from "../../domain/agentProtocol.js";
import type { AdvertisedSessionOption } from "../../domain/acpProjection.js";
import { agentDefinitionToManagementForm, type ManagementFormValues } from "../../discovery/agentConfig.js";
import type { ArgumentListEditor } from "../../webview/argumentList.js";
import { SCOPE_LABELS } from "../scopeLabels.js";
import type { ViewSessionState } from "../../client/viewSessionState.js";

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
  scope: "global" | "project";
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
  scope: "global" | "project";
  projectId?: string;
  entryRevision: string;
  revision: string;
  affected: Array<{ projectId: string; chatIds: string[] }>;
  reveals: "global" | "none";
};

export type EnvRow = { key: HTMLInputElement; value: HTMLInputElement; row: HTMLElement };

export type ConfigurationDraft = {
  editingName: string | null;
  dirty: boolean;
  /** Revisions the form was opened against — the CAS basis for every scope,
   * captured when the entry was read (a broadcast never silently advances it). */
  revisions: { global: string | null; project: string | null };
  argsEditor: ArgumentListEditor;
  envRows: EnvRow[];
};

/** The state the renderers and the controller share. */
export type ConfigurationViewState = {
  configurationDraft: ConfigurationDraft | undefined;
  pendingRemovalPlan: AgentRemovalPlan | undefined;
};

export type ConfigurationViewDeps = {
  readonly ctx: {
    
    readonly session: Pick<ViewSessionState, "selection">;postToHost(message: Record<string, unknown>): void;
  };
  readonly state: ConfigurationViewState;
  readonly configurationEnv: HTMLDivElement;
  readonly configurationHiddenOptions: HTMLDivElement;
  readonly configurationHiddenOptionsExtra: HTMLTextAreaElement;
  readonly configurationNotice: HTMLParagraphElement;
  readonly configurationConflict: HTMLElement;
  readonly configurationName: HTMLInputElement;
  readonly configurationDisplayName: HTMLInputElement;
  readonly configurationCommand: HTMLInputElement;
  readonly configurationProtocol: HTMLSelectElement;
  readonly configurationScope: HTMLSelectElement;
  readonly configurationRemoval: HTMLElement;
  readonly configurationList: HTMLUListElement;
  readonly configurationEmpty: HTMLParagraphElement;
  readonly configurationStoreNotice: HTMLParagraphElement;
  readonly argsEditor: ArgumentListEditor;
  useCurrentConfigurationValue(): void;
  submitConfiguration(explicitRevision?: string | null): void;
  setConfigurationStatus(text: string, result: string): void;
  hideConfigurationConflict(): void;
  hideConfigurationNotice(): void;
  updateConfigurationPreview(): void;
  hideRemovalPlan(): void;
  refreshConfiguration(): Promise<void>;
  currentConfigurationFacts(): ConfigurationFacts | undefined;
  advertisedOptionsFor(agentName: string | undefined): readonly AdvertisedSessionOption[];
  preselectedScope(): "global" | "project";
  syncConfigurationListVisibility(): void;
  openConfigurationEditor(entry?: ConfigurationEntry, raw?: boolean): void;
};

export type ConfigurationView = {
  applyFormValues(values: ManagementFormValues, agentName: string): void;
  renderEnvRows(env: Record<string, string>): void;
  appendEnvRow(key: string, value: string): void;
  renderHiddenOptions(agentName: string | undefined, hidden: readonly string[]): void;
  readHiddenOptions(): string[];
  agentProtocolLabel(protocol: AgentProtocol | undefined): string;
  showConfigurationChangedNotice(): void;
  renderConfigurationConflict(rejected: Record<string, unknown>): void;
  renderRejectedRemoval(rejected: Record<string, unknown>): void;
  renderRemovalPlan(plan: AgentRemovalPlan, renewed: boolean): void;
  renderRemovalPartial(message: Record<string, unknown>): void;
  renderConfigurationList(): void;
};

export function createConfigurationView(deps: ConfigurationViewDeps): ConfigurationView {
  const {
    ctx, state, configurationEnv, configurationNotice, configurationConflict, configurationName,
    configurationDisplayName, configurationCommand, configurationProtocol, configurationScope, configurationRemoval, configurationList,
    configurationEmpty, configurationStoreNotice, configurationHiddenOptions, configurationHiddenOptionsExtra,
    argsEditor, useCurrentConfigurationValue, submitConfiguration,
    setConfigurationStatus, hideConfigurationConflict, hideConfigurationNotice, updateConfigurationPreview,
    hideRemovalPlan, refreshConfiguration, currentConfigurationFacts, advertisedOptionsFor, preselectedScope,
    syncConfigurationListVisibility, openConfigurationEditor,
  } = deps;

  function hiddenOptionCountSuffix(hidden: readonly string[] | undefined): string {
    return hidden !== undefined && hidden.length > 0 ? `, ${hidden.length} hidden option(s)` : "";
  }

  function renderHiddenOptions(agentName: string | undefined, hidden: readonly string[]): void {
    configurationHiddenOptions.replaceChildren();
    const advertised = advertisedOptionsFor(agentName);
    const hiddenSet = new Set(hidden);
    const advertisedIds = new Set(advertised.map(option => option.id));
    for (const option of advertised) {
      const label = document.createElement("label");
      label.className = "hidden-option";
      const box = document.createElement("input");
      box.type = "checkbox";
      box.dataset.role = "configuration-hidden-option";
      box.dataset.optionId = option.id;
      box.checked = hiddenSet.has(option.id);
      const text = document.createElement("span");
      text.textContent = `${option.name} (${option.id})`;
      label.append(box, text);
      configurationHiddenOptions.append(label);
    }
    configurationHiddenOptionsExtra.value = hidden.filter(id => !advertisedIds.has(id)).join(", ");
  }

  function readHiddenOptions(): string[] {
    const ids: string[] = [];
    const add = (raw: string): void => {
      const id = raw.trim();
      if (id.length > 0 && !ids.includes(id)) ids.push(id);
    };
    for (const box of [...configurationHiddenOptions.querySelectorAll("input[type=checkbox]")] as unknown as HTMLInputElement[]) {
      if (box.checked && typeof box.dataset.optionId === "string") add(box.dataset.optionId);
    }
    for (const part of configurationHiddenOptionsExtra.value.split(/[,\n]/)) add(part);
    return ids;
  }

  function renderEnvRows(env: Record<string, string>): void {
    if (state.configurationDraft === undefined) return;
    configurationEnv.replaceChildren();
    state.configurationDraft.envRows = [];
    for (const [key, value] of Object.entries(env)) appendEnvRow(key, value);
  }

  /** The one structured-field writer shared by applyEntryToForm and the conflict card's Use current. */
  function applyFormValues(values: ManagementFormValues, agentName: string): void {
    configurationDisplayName.value = values.displayName;
    configurationCommand.value = values.command;
    configurationProtocol.value = values.protocol;
    argsEditor.update(values.args);
    renderEnvRows(values.env);
    renderHiddenOptions(agentName, values.hiddenOptions);
  }

  function appendEnvRow(key: string, value: string): void {
    if (state.configurationDraft === undefined) return;
    const row = document.createElement("div");
    row.className = "env-row";
    row.dataset.role = "configuration-env-row";
    const keyInput = document.createElement("input");
    keyInput.type = "text";
    keyInput.autocomplete = "off";
    keyInput.placeholder = "KEY";
    keyInput.dataset.role = "configuration-env-key";
    keyInput.value = key;
    const valueInput = document.createElement("input");
    valueInput.type = "text";
    valueInput.autocomplete = "off";
    valueInput.placeholder = "value";
    valueInput.dataset.role = "configuration-env-value";
    valueInput.value = value;
    const remove = document.createElement("button");
    remove.type = "button";
    remove.dataset.role = "configuration-env-remove";
    remove.textContent = "Remove";
    remove.addEventListener("click", () => {
      if (state.configurationDraft === undefined) return;
      state.configurationDraft.envRows = state.configurationDraft.envRows.filter(candidate => candidate.row !== row);
      state.configurationDraft.dirty = true;
      row.remove();
      updateConfigurationPreview();
    });
    row.append(keyInput, valueInput, remove);
    configurationEnv.append(row);
    state.configurationDraft.envRows.push({ key: keyInput, value: valueInput, row });
  }

  function agentProtocolLabel(protocol: AgentProtocol | undefined): string {
    if (protocol === "v2") return "ACP v2";
    if (protocol === "auto") return "Auto";
    return "ACP v1";
  }

  function showConfigurationChangedNotice(): void {
    configurationNotice.replaceChildren();
    const text = document.createElement("span");
    text.textContent = "Configuration changed in another tab. Your edits are kept.";
    const use = document.createElement("button");
    use.type = "button";
    use.dataset.role = "configuration-notice-use-current";
    use.textContent = "Use current";
    use.addEventListener("click", useCurrentConfigurationValue);
    configurationNotice.append(text, use);
    configurationNotice.hidden = false;
  }

  function renderConfigurationConflict(rejected: Record<string, unknown>): void {
    if (state.configurationDraft === undefined) return;
    configurationConflict.replaceChildren();
    const heading = document.createElement("p");
    heading.textContent = "This entry changed in another tab. Nothing was written.";
    const scope = typeof rejected.scope === "string" ? rejected.scope : "";
    const revision = typeof rejected.entryRevision === "string" ? rejected.entryRevision : "(no revision)";
    const current = rejected.current as AgentDefinition | null;
    const projection = current === null ? undefined : agentDefinitionToManagementForm(current);
    const detail = document.createElement("p");
    detail.dataset.role = "configuration-current";
    detail.textContent = projection?.ok
      ? `Current in ${scope === "project" ? "This project" : scope === "global" ? "Global" : scope}: ${projection.values.command} — ${projection.values.args.length} argument(s)${Object.keys(projection.values.env).length > 0 ? `, ${Object.keys(projection.values.env).length} environment value(s)` : ""}${hiddenOptionCountSuffix(projection.values.hiddenOptions)} (revision ${revision}).`
      : current === null ? `Current: this entry no longer exists (revision ${revision}).` : `Current: the stored entry cannot be shown in the structured form (revision ${revision}). Use current to adopt it.`;
    const applyMine = document.createElement("button");
    applyMine.type = "button";
    applyMine.dataset.role = "configuration-apply-mine";
    applyMine.textContent = "Apply mine with current revision";
    applyMine.addEventListener("click", () => {
      const expected = typeof rejected.entryRevision === "string" ? rejected.entryRevision : null;
      submitConfiguration(expected);
    });
    const useCurrent = document.createElement("button");
    useCurrent.type = "button";
    useCurrent.dataset.role = "configuration-use-current";
    useCurrent.textContent = "Use current";
    useCurrent.addEventListener("click", () => {
      if (current === null) {
        useCurrentConfigurationValue();
        return;
      }
      const values = agentDefinitionToManagementForm(current);
      if (!values.ok) { setConfigurationStatus(`Refused: ${values.error}`, "refused"); return; }
      const agentName = state.configurationDraft!.editingName ?? configurationName.value;
      configurationName.value = agentName;
      applyFormValues(values.values, agentName);
      configurationScope.value = rejected.scope === "project" ? "project" : "global";
      state.configurationDraft!.revisions = {
        global: rejected.scope === "global" && typeof rejected.entryRevision === "string" ? rejected.entryRevision : state.configurationDraft!.revisions.global,
        project: rejected.scope === "project" && typeof rejected.entryRevision === "string" ? rejected.entryRevision : state.configurationDraft!.revisions.project,
      };
      state.configurationDraft!.dirty = false;
      hideConfigurationConflict();
      hideConfigurationNotice();
      setConfigurationStatus("Using the current value.", "current");
      updateConfigurationPreview();
    });
    configurationConflict.append(heading, detail, applyMine, useCurrent);
    configurationConflict.hidden = false;
  }

  /**
   * A rejected remove is not a save conflict. Show the current
   * value/scope, refresh the facts and offer an explicit revision retry.
   */
  function renderRejectedRemoval(rejected: Record<string, unknown>): void {
    configurationRemoval.replaceChildren();
    const operation = rejected.operation === "remove" ? "remove" : "save";
    const name = typeof rejected.name === "string" ? rejected.name : "This entry";
    const scope = typeof rejected.scope === "string" ? rejected.scope : "";
    const revision = typeof rejected.entryRevision === "string" ? rejected.entryRevision : "(no revision)";
    const current = rejected.current as AgentDefinition | null;
    const projection = current === null ? undefined : agentDefinitionToManagementForm(current);
    const heading = document.createElement("p");
    heading.textContent = operation === "remove"
      ? "This entry changed in another tab. Nothing was removed."
      : "This entry changed in another tab. Nothing was saved.";
    const detail = document.createElement("p");
    detail.dataset.role = "configuration-current";
    detail.textContent = projection?.ok
      ? `Current in ${scope === "project" ? "This project" : scope === "global" ? "Global" : scope}: ${projection.values.command} — ${projection.values.args.length} argument(s)${Object.keys(projection.values.env).length > 0 ? `, ${Object.keys(projection.values.env).length} environment value(s)` : ""}${hiddenOptionCountSuffix(projection.values.hiddenOptions)} (revision ${revision}).`
      : current === null ? `Current: this entry no longer exists (revision ${revision}).` : `Current: the stored entry cannot be shown in the structured form (revision ${revision}).`;
    configurationRemoval.append(heading, detail);
    if (operation === "remove" && typeof rejected.entryRevision === "string") {
      const retry = document.createElement("button");
      retry.type = "button";
      retry.dataset.role = "configuration-retry-remove";
      retry.textContent = "Retry removal with the current revision";
      retry.addEventListener("click", () => {
        ctx.postToHost({
          command: "configuration/agent-definition-remove",
          scope: "project",
          name,
          expectedRevision: rejected.entryRevision,
        });
        hideRemovalPlan();
        setConfigurationStatus("Removing override…", "pending");
      });
      configurationRemoval.append(retry);
    }
    const dismiss = document.createElement("button");
    dismiss.type = "button";
    dismiss.dataset.role = "configuration-rejected-dismiss";
    dismiss.textContent = "Dismiss";
    dismiss.addEventListener("click", () => hideRemovalPlan());
    configurationRemoval.append(dismiss);
    configurationRemoval.hidden = false;
    void refreshConfiguration();
  }

  /** The revealed layer in user words — never a raw scope enum. */
  function revealedLabel(reveals: AgentRemovalPlan["reveals"]): string {
    return reveals === "global" ? "the Global agent definition" : "nothing (no definition remains)";
  }

  /** Inline confirmation — scope, current affected set and the revealed layer. */
  function renderRemovalPlan(plan: AgentRemovalPlan, renewed: boolean): void {
    state.pendingRemovalPlan = plan;
    configurationRemoval.replaceChildren();
    const heading = document.createElement("p");
    heading.dataset.role = "configuration-removal-heading";
    heading.textContent = `Remove ${plan.name} (${plan.scope === "project" ? "This project" : "Global"})?`;
    const scope = document.createElement("p");
    scope.dataset.role = "configuration-removal-scope";
    scope.textContent = plan.scope === "project"
      ? "Only this project's override is deleted. Every live process keeps running."
      : "Only projects inheriting the Global agent definition are affected; projects with their own override keep running.";
    const affected = document.createElement("p");
    affected.dataset.role = "configuration-removal-affected";
    const live = plan.affected.reduce((sum, group) => sum + group.chatIds.length, 0);
    affected.textContent = live === 0
      ? "No live chats will be stopped."
      : `${live} live chat(s) will be stopped: ${plan.affected
        .filter(group => group.chatIds.length > 0)
        .map(group => `${group.projectId} (${group.chatIds.length})`)
        .join(", ")}.`;
    const reveals = document.createElement("p");
    reveals.dataset.role = "configuration-removal-reveals";
    reveals.textContent = `After removal this name reveals ${revealedLabel(plan.reveals)}.`;
    const confirm = document.createElement("button");
    confirm.type = "button";
    confirm.dataset.role = "configuration-removal-confirm";
    confirm.textContent = renewed ? "Confirm renewed removal" : "Confirm removal";
    confirm.addEventListener("click", () => {
      if (state.pendingRemovalPlan === undefined) return;
      ctx.postToHost({ command: "configuration/agent-remove-confirm", name: state.pendingRemovalPlan.name });
      setConfigurationStatus("Removing…", "pending");
    });
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.dataset.role = "configuration-removal-cancel";
    cancel.textContent = "Cancel";
    cancel.addEventListener("click", () => {
      ctx.postToHost({ command: "configuration/agent-remove-cancel" });
      hideRemovalPlan();
      setConfigurationStatus("", "");
    });
    configurationRemoval.append(heading, scope, affected, reveals, confirm, cancel);
    configurationRemoval.hidden = false;
  }

  /** A partial outcome names what actually happened — never a rollback claim. */
  function renderRemovalPartial(message: Record<string, unknown>): void {
    state.pendingRemovalPlan = undefined;
    configurationRemoval.replaceChildren();
    const heading = document.createElement("p");
    heading.dataset.role = "configuration-removal-outcome";
    const name = typeof message.name === "string" ? message.name : "";
    const survivors = Array.isArray(message.survivors) ? message.survivors.filter((id): id is string => typeof id === "string") : [];
    const stage = message.stage === "retirement" ? "retirement" : "write";
    const reason = typeof message.reason === "string" ? message.reason : "";
    heading.textContent = stage === "retirement"
      ? `Removal stopped: ${survivors.length} chat(s) could not be retired (${survivors.join(", ")}; ${reason}). ${name} was not removed and consent was kept.`
      : `Processes were stopped but ${name} was not removed (${reason}). The entry is still stored — nothing was rolled back.`;
    configurationRemoval.append(heading);
    configurationRemoval.hidden = false;
  }

  function renderConfigurationList(): void {
    const selection = ctx.session.selection;
    const facts = currentConfigurationFacts();
    renderConfigurationStoreNotice(facts);
    if (state.configurationDraft === undefined) configurationScope.value = preselectedScope();
    configurationList.replaceChildren();
    if (facts === undefined) {
      configurationEmpty.textContent = selection.kind === "present" ? "Loading agents…" : "Loading global agents…";
      syncConfigurationListVisibility();
      return;
    }
    if (facts.entries.length === 0) configurationEmpty.textContent = "No agents.";
    syncConfigurationListVisibility();
    for (const entry of facts.entries) {
      const row = document.createElement("li");
      row.className = "configuration-row";
      row.dataset.agentDefinition = entry.name;
      row.dataset.scope = entry.scope;
      const badge = document.createElement("span");
      badge.className = "acp-chip configuration-scope-badge";
      badge.dataset.role = "configuration-scope-label";
      if (entry.scope === "project") badge.dataset.tone = "accent";
      badge.textContent = SCOPE_LABELS[entry.scope];
      const summary = document.createElement("span");
      summary.className = "configuration-summary";
      summary.textContent = `${entry.name} — ${entry.agentDefinition.command} — ${(entry.agentDefinition.args ?? []).length} argument(s)${entry.agentDefinition.env !== undefined ? `, ${Object.keys(entry.agentDefinition.env).length} environment value(s)` : ""}, ${agentProtocolLabel(entry.agentDefinition.protocol)}${hiddenOptionCountSuffix(entry.agentDefinition.hiddenOptions)}`;
      row.append(badge, summary);
      const projection = agentDefinitionToManagementForm(entry.agentDefinition);
      if (!projection.ok) {
        const refusal = document.createElement("span");
        refusal.className = "configuration-lossy";
        refusal.dataset.role = "configuration-lossy";
        refusal.textContent = `Cannot be shown in the structured form: ${projection.error}.`;
        row.append(refusal);
      }
      const edit = document.createElement("button");
      edit.type = "button";
      edit.className = "edit-agent-definition";
      edit.dataset.role = "configuration-edit";
      edit.textContent = "Edit";
      edit.addEventListener("click", () => openConfigurationEditor(entry));
      const raw = document.createElement("button");
      raw.type = "button";
      raw.className = "edit-agent-definition-raw";
      raw.dataset.role = "configuration-edit-raw";
      raw.textContent = "Raw JSON";
      raw.addEventListener("click", () => openConfigurationEditor(entry, true));
      row.append(edit, raw);
      // Agent removal is confirmed; override removal is the
      // distinct, process-preserving action and is offered only when one exists.
      // Removal is project-context work (affected chats, exact override); the
      // project-less welcome view is authoring-only.
      if (selection.kind === "present") {
        const removeAgent = document.createElement("button");
        removeAgent.type = "button";
        removeAgent.className = "remove-agent";
        removeAgent.dataset.role = "configuration-remove-agent";
        removeAgent.textContent = "Remove agent";
        removeAgent.addEventListener("click", () => {
          ctx.postToHost({ command: "configuration/agent-remove-plan", name: entry.name, scope: "global" });
          setConfigurationStatus("Preparing removal…", "pending");
        });
        row.append(removeAgent);
      }
      if (selection.kind === "present" && entry.layers.project !== undefined) {
        const removeOverride = document.createElement("button");
        removeOverride.type = "button";
        removeOverride.className = "remove-override";
        removeOverride.dataset.role = "configuration-remove-override";
        removeOverride.textContent = "Remove override";
        removeOverride.addEventListener("click", () => {
          ctx.postToHost({
            command: "configuration/agent-definition-remove",
            scope: "project",
            name: entry.name,
            expectedRevision: entry.layers.project!.revision,
          });
          setConfigurationStatus("Removing override…", "pending");
        });
        row.append(removeOverride);
      }
      const layers = document.createElement("details");
      layers.className = "configuration-layers";
      const layersSummary = document.createElement("summary");
      layersSummary.textContent = "Layers";
      const layerList = document.createElement("ul");
      for (const [key, label] of [["global", "Global"], ["project", "This project"]] as const) {
        const layer = entry.layers[key];
        if (layer === undefined) continue;
        const item = document.createElement("li");
        item.dataset.layer = key;
        item.textContent = `${label}: ${layer.agentDefinition.command} — ${(layer.agentDefinition.args ?? []).length} argument(s)${layer.agentDefinition.env !== undefined ? `, ${Object.keys(layer.agentDefinition.env).length} environment value(s)` : ""}, ${agentProtocolLabel(layer.agentDefinition.protocol)}${hiddenOptionCountSuffix(layer.agentDefinition.hiddenOptions)}`;
        layerList.append(item);
      }
      layers.append(layersSummary, layerList);
      row.append(layers);
      configurationList.append(row);
    }
  }

  /** An unreadable store or skipped raw records are never silent. */
  function renderConfigurationStoreNotice(facts: ConfigurationFacts | undefined): void {
    const diagnostics = facts?.diagnostics ?? [];
    if (facts?.storeState === "error") {
      configurationStoreNotice.dataset.state = "error";
      configurationStoreNotice.textContent = `Configuration files could not be read${diagnostics.length > 0 ? `: ${diagnostics.join("; ")}` : "."} Writes are refused until they are fixed.`;
      configurationStoreNotice.hidden = false;
      return;
    }
    if (diagnostics.length > 0) {
      configurationStoreNotice.dataset.state = "skipped";
      configurationStoreNotice.textContent = `Some stored agent definitions were skipped: ${diagnostics.join("; ")}.`;
      configurationStoreNotice.hidden = false;
      return;
    }
    configurationStoreNotice.textContent = "";
    configurationStoreNotice.hidden = true;
  }

  return {
    applyFormValues,
    renderEnvRows,
    appendEnvRow,
    renderHiddenOptions,
    readHiddenOptions,
    agentProtocolLabel,
    showConfigurationChangedNotice,
    renderConfigurationConflict,
    renderRejectedRemoval,
    renderRemovalPlan,
    renderRemovalPartial,
    renderConfigurationList,
  };
}
