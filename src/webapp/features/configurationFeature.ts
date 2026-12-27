// 8F3: the agent-management drawer out of main.ts. The moved bodies are
// the pre-split text; only module-scope reads became `ctx.*`. No module-scope
// mutable state.

import type { ServerFrame } from "../../wire/standaloneFrames.js";
import type { ClientCommand } from "../../wire/clientCommands.js";
import type { ClientHttp } from "../../client/ports.js";
import type { AgentProtocol } from "../../domain/agentProtocol.js";
import type { AdvertisedSessionOption } from "../../domain/acpProjection.js";
import {
  agentDefinitionToManagementForm,
  type ManagementFormValues,
} from "../../discovery/agentConfig.js";
import {
  AGENT_MANAGEMENT_COPY as COPY, formProblem, readEnvironment, revisionsOf, saveCommand, savePreview, type AgentScope, type ConfigurationEntry, type ConfigurationFacts,
} from "../../presentation/agentManagement.js";
import { createArgumentListEditor } from "../../webview/argumentList.js";
import { buildConfigurationDom } from "./configurationDom.js";
import { createConfigurationFrameHandlers, parseAdvertisedOptions, type ConfigurationPendingState } from "./configurationFrames.js";
import { createConfigurationRaw } from "./configurationRaw.js";
import { frameTable, type ShellFrames } from "../../client/frameHandler.js";
import { GLOBAL_FACTS_KEY } from "../globalFacts.js";
import type { ShellController } from "../shell.js";
import { renderStatusChip } from "../statusChip.js";
import {
  createConfigurationView,
  markEdited,
  type ConfigurationDraft,
  type ConfigurationViewState,
} from "./configurationView.js";
import type { ViewSessionState } from "../../client/viewSessionState.js";
/** Reassigned shell state is read through functions so the call site sees the
 * live value. `showRefusal` and `refreshLauncher` are main's until 8F7/8F5;
 * the drawer is opened through main's `openShellDrawer`. */
export type ConfigurationFeatureCtx = {
  readonly http: ClientHttp;
  readonly shell: ShellController;
  readonly drawerHome: HTMLElement;
  readonly session: Pick<ViewSessionState, "selection">;
  postToHost(message: ClientCommand): void;
  showRefusal(reason: string): void;
  refreshLauncher(): void;
  openDrawer(key: "agent-management"): void;
};

export type ConfigurationFeature = {
  mount(): void;
  handleMessage(frame: ServerFrame): void;
  readonly frames: ShellFrames;
  /** Open the management drawer from outside (launcher, empty surface). */
  open(): void;
  /** The drawer-open hook main runs after `shell.openDrawer`. */
  openInDrawer(): void;
  applyPreselect(): void;
  refresh(): Promise<void>;
  isOpen(): boolean;
  /** The form holds edits that were not saved. */
  hasUnsavedEdits(): boolean;
  scopeForAgent(agentKey: string): "global" | "project" | undefined;
  setAuthorized(authorized: boolean): void;
  /** Socket close: end pending operations while keeping typed values. */
  onDisconnected(): void;
};

export function createConfigurationFeature(ctx: ConfigurationFeatureCtx): ConfigurationFeature {
  const shell = ctx.shell;

  // ---------------------------------------------------------------------------
  // Body-owned agent definition management
  // surface. It never lives inside #app (the chat mount owns that node) and is
  // usable without a live chat. Every value is rendered as text via
  // textContent/createElement — never innerHTML of untrusted strings.
  // ---------------------------------------------------------------------------

  const configurationFacts = new Map<string, ConfigurationFacts>();
  // The management projection is the ONLY env-bearing source for the editor.
  // Broadcasts are env-redacted and must never overwrite it.
  const managementEntries = new Map<string, Map<string, ConfigurationEntry>>();
  const state: ConfigurationViewState = { configurationDraft: undefined, saving: undefined, pendingRemovalPlan: undefined };
  const pendingState: ConfigurationPendingState = { editorOpen: undefined, useCurrent: false };
  let pendingStatus = false;

  function currentConfigurationFacts(): ConfigurationFacts | undefined {
    const selection = ctx.session.selection;
    return configurationFacts.get(selection.kind === "present" ? selection.projectId : GLOBAL_FACTS_KEY);
  }

  function rememberManagementEntries(projectId: string, entries: ConfigurationEntry[]): void {
    const byName = new Map<string, ConfigurationEntry>();
    for (const entry of entries) {
      if (typeof entry.name === "string") byName.set(entry.name, entry);
    }
    managementEntries.set(projectId, byName);
  }

  /** Env-bearing entry only when it is the exact revision the caller saw. */
  function managementEntryFor(projectId: string, name: string, entryRevision: string): ConfigurationEntry | undefined {
    const cached = managementEntries.get(projectId)?.get(name);
    return cached !== undefined && cached.entryRevision === entryRevision ? cached : undefined;
  }

  function requestManagement(): void {
    ctx.postToHost({ command: "configuration/read" });
  }

  /** The scope the user chose before "Add agent"; it holds for the project it was chosen in. */
  let chosenScope: { projectId: string; scope: "global" | "project" } | undefined;

  function selectedFactsKey(): string {
    const selection = ctx.session.selection;
    return selection.kind === "present" ? selection.projectId : GLOBAL_FACTS_KEY;
  }

  function preselectedScope(): "global" | "project" {
    if (chosenScope?.projectId === selectedFactsKey()) return chosenScope.scope;
    return ctx.session.selection.kind === "present" ? "project" : "global";
  }

  const {
    configurationShell,
    configurationStatus,
    configurationNotice,
    configurationStoreNotice,
    configurationScope,
    configurationAdd,
    configurationList,
    configurationEmpty,
    configurationRemoval,
    configurationForm,
    configurationFormTitle,
    configurationName,
    configurationDisplayName,
    configurationCommand,
    configurationProtocol,
    configurationArgsHost,
    configurationEnv,
    configurationEnvAdd,
    configurationHiddenOptions,
    configurationHiddenExtra,
    configurationPreview,
    configurationRawToggle,
    configurationRaw,
    configurationRawApply,
    configurationRawRefusal,
    configurationConflict,
    configurationCancel,
  } = buildConfigurationDom();
  const argsEditor = createArgumentListEditor();

  const {
    applyFormValues,
    renderEnvRows,
    appendEnvRow,
    renderHiddenOptions,
    readHiddenOptions,
    showConfigurationChangedNotice,
    renderConfigurationConflict,
    renderRejectedRemoval,
    renderRemovalPlan,
    renderRemovalPartial,
    renderConfigurationList,
  } = createConfigurationView({
    ctx,
    state,
    configurationEnv,
    configurationHiddenOptions,
    configurationHiddenOptionsExtra: configurationHiddenExtra,
    configurationNotice,
    configurationConflict,
    configurationName,
    configurationDisplayName,
    configurationCommand,
    configurationProtocol,
    configurationScope,
    configurationRemoval,
    configurationList,
    configurationEmpty,
    configurationStoreNotice,
    argsEditor,
    useCurrentConfigurationValue,
    submitConfiguration,
    setConfigurationStatus,
    hideConfigurationConflict,
    hideConfigurationNotice,
    updateConfigurationPreview,
    hideRemovalPlan,
    refreshConfiguration,
    currentConfigurationFacts,
    advertisedOptionsFor,
    preselectedScope,
    syncConfigurationListVisibility,
    openConfigurationEditor,
    refreshRawView: (definition, agentName) => refreshRawView(definition, agentName),
  });

  const { reopenRawView, hideRawView, openRawView, refreshRawView, applyRawJson, clearRawView, pendingRawEdits } = createConfigurationRaw({
    state,
    configurationRaw,
    configurationRawApply,
    configurationRawToggle,
    configurationRawRefusal,
    configurationName,
    configurationDisplayName,
    configurationCommand,
    configurationProtocol,
    argsEditor,
    readEnvRows,
    readHiddenOptions,
    renderEnvRows,
    renderHiddenOptions,
    setConfigurationStatus,
    updateConfigurationPreview,
  });

  function scopeForAgent(agentKey: string): "global" | "project" | undefined {
    const selection = ctx.session.selection;
    if (selection.kind !== "present") return undefined;
    return configurationFacts.get(selection.projectId)?.entries.find(entry => entry.name === agentKey)?.scope;
  }
  function advertisedOptionsFor(agentName: string | undefined): readonly AdvertisedSessionOption[] {
    if (agentName === undefined || agentName.length === 0) return [];
    return currentConfigurationFacts()?.advertisedOptions?.[agentName] ?? [];
  }
  function setConfigurationStatus(text: string, result: string): void {
    pendingStatus = result === "pending";
    renderStatusChip(configurationStatus, text, result);
  }

  function hideConfigurationNotice(): void {
    configurationNotice.replaceChildren();
    configurationNotice.hidden = true;
  }

  function hideConfigurationConflict(): void {
    configurationConflict.replaceChildren();
    configurationConflict.hidden = true;
  }

  function readEnvRows(): { env: Record<string, string>; error?: string } {
    return readEnvironment((state.configurationDraft?.envRows ?? []).map(row => ({ key: row.key.value, value: row.value.value })));
  }

  const chosenFormScope = (): AgentScope => configurationScope.value === "project" ? "project" : "global";

  function updateConfigurationPreview(): void {
    if (state.configurationDraft === undefined) return;
    const existing = currentConfigurationFacts()?.entries.find(entry => entry.name === configurationName.value);
    configurationPreview.textContent = savePreview(formValues(), chosenFormScope(), existing);
  }

  function applyEntryToForm(entry: ConfigurationEntry): string | undefined {
    // Set the name before projection: the raw fallback still needs it.
    configurationName.value = entry.name;
    configurationName.readOnly = true;
    const projection = agentDefinitionToManagementForm(entry.agentDefinition);
    if (!projection.ok) return projection.error;
    applyFormValues(projection.values, entry.name);
    configurationScope.value = entry.scope === "project" ? "project" : "global";
    return undefined;
  }

  /** A draft replaces the list; only save or cancel brings the full set back. */
  function syncConfigurationListVisibility(): void {
    const editing = state.configurationDraft !== undefined;
    configurationList.hidden = editing;
    configurationEmpty.hidden = editing || (currentConfigurationFacts()?.entries.length ?? 0) !== 0;
  }

  function openConfigurationEditor(entry?: ConfigurationEntry, raw = false): void {
    const selection = ctx.session.selection;
    // The welcome surface authors the project-less global layer.
    const projectId = selection.kind === "present" ? selection.projectId : GLOBAL_FACTS_KEY;
    const draft: ConfigurationDraft = {
      editingName: entry?.name ?? null,
      dirty: false,
      edits: 0,
      revisions: revisionsOf(entry),
      argsEditor,
      envRows: [],
    };
    state.configurationDraft = draft;
    syncConfigurationListVisibility();
    hideConfigurationNotice();
    hideConfigurationConflict();
    configurationForm.hidden = true;
    if (entry === undefined) {
      showConfigurationEditor(undefined, raw);
      return;
    }
    // Never project an env-free broadcast snapshot into the form: use the
    // env-bearing management entry (same revision) or fetch it first.
    const source = managementEntryFor(projectId, entry.name, entry.entryRevision);
    if (source === undefined) {
      pendingState.editorOpen = { name: entry.name, raw };
      setConfigurationStatus("Loading the current agent definition…", "pending");
      requestManagement();
      return;
    }
    showConfigurationEditor(source, raw);
  }

  /** Empty structured fields — never a previous entry's values. */
  function clearStructuredFields(): void {
    configurationDisplayName.value = "";
    configurationCommand.value = "";
    configurationProtocol.value = "v1";
    argsEditor.update([]);
    renderEnvRows({});
    renderHiddenOptions(undefined, []);
  }


  function showConfigurationEditor(entry: ConfigurationEntry | undefined, raw: boolean): void {
    configurationForm.hidden = false;
    // A new draft never inherits the previous draft's raw text.
    clearRawView();
    hideRawView();
    configurationRawRefusal.hidden = true;
    configurationFormTitle.textContent = entry === undefined ? "Add agent" : `Edit ${entry.name}`;
    configurationName.readOnly = entry !== undefined;
    if (entry === undefined) {
      configurationName.value = "";
      clearStructuredFields();
      configurationScope.value = preselectedScope();
    } else {
      const failure = applyEntryToForm(entry);
      if (failure !== undefined) {
        // The structured form cannot represent this entry: refuse visibly and
        // offer the raw view (validated on apply before anything is written).
        // Its fields stay empty, so a structured save is refused — never lossy.
        clearStructuredFields();
        configurationRawRefusal.hidden = false;
        configurationRawRefusal.textContent = `The structured form cannot represent this agent definition (${failure}). Use raw JSON.`;
        openRawView(entry);
      } else if (raw) {
        openRawView(entry);
      }
    }
    updateConfigurationPreview();
  }


  function formValues(): ManagementFormValues {
    return {
      name: configurationName.value,
      displayName: configurationDisplayName.value,
      command: configurationCommand.value,
      args: state.configurationDraft?.argsEditor.read() ?? [],
      env: readEnvRows().env,
      protocol: configurationProtocol.value as AgentProtocol,
      hiddenOptions: readHiddenOptions(),
    };
  }

  function submitConfiguration(explicitRevision?: string | null): void {
    const draft = state.configurationDraft;
    // The first save moves the revision a second one would name.
    if (draft === undefined || state.saving !== undefined) return;
    if (ctx.session.selection.kind !== "present" && configurationScope.value !== "global") {
      setConfigurationStatus("Select a project before saving agent definitions.", "refused");
      return;
    }
    const raw = pendingRawEdits();
    if (raw === "both") {
      setConfigurationStatus(COPY.rawAndForm, "refused");
      return;
    }
    if (raw === "apply" && !applyRawJson()) {
      setConfigurationStatus(COPY.rawRefused, "refused");
      return;
    }
    const values = formValues();
    const error = formProblem(values, readEnvRows().error);
    if (error !== undefined) {
      setConfigurationStatus(`Refused: ${error}`, "refused");
      return;
    }
    const scope = chosenFormScope();
    ctx.postToHost(saveCommand(values, scope, explicitRevision !== undefined ? explicitRevision : draft.revisions[scope]));
    state.saving = { draft, edits: draft.edits };
    setConfigurationStatus(COPY.saving, "pending");
  }

  function useCurrentConfigurationValue(): void {
    if (state.configurationDraft === undefined) return;
    if (state.configurationDraft.editingName === null) {
      // A new agent has no stored value to go back to; what was typed stays.
      hideConfigurationNotice();
      hideConfigurationConflict();
      return;
    }
    const selection = ctx.session.selection;
    const projectId = selection.kind === "present" ? selection.projectId : GLOBAL_FACTS_KEY;
    const facts = currentConfigurationFacts();
    const effective = facts?.entries.find(candidate => candidate.name === state.configurationDraft!.editingName);
    if (effective === undefined) {
      closeConfigurationForm();
      setConfigurationStatus(COPY.gone, "refused");
      return;
    }
    // The notice is fed by an env-free broadcast: re-read the management
    // projection rather than adopting facts that omitted environment values.
    const entry = managementEntryFor(projectId, effective.name, effective.entryRevision);
    if (entry === undefined) {
      pendingState.useCurrent = true;
      setConfigurationStatus("Refreshing the current value…", "pending");
      requestManagement();
      return;
    }
    const failure = applyEntryToForm(entry);
    if (failure !== undefined) {
      setConfigurationStatus(`Refused: ${failure}`, "refused");
      return;
    }
    state.configurationDraft.revisions = revisionsOf(entry);
    state.configurationDraft.dirty = false;
    state.configurationDraft.edits += 1;
    refreshRawView(entry.agentDefinition, entry.name);
    hideConfigurationNotice();
    hideConfigurationConflict();
    setConfigurationStatus(COPY.usingCurrent, "current");
    updateConfigurationPreview();
  }

  /** Says so when the stored entry of an edited draft is not the one the draft started from. */
  function syncConfigurationChangedNotice(): void {
    const draft = state.configurationDraft;
    if (draft === undefined || draft.editingName === null || state.saving?.draft === draft) return;
    const now = revisionsOf(currentConfigurationFacts()?.entries.find(entry => entry.name === draft.editingName));
    if (now.global === draft.revisions.global && now.project === draft.revisions.project) hideConfigurationNotice();
    else if (draft.dirty) showConfigurationChangedNotice();
  }

  /** Ends the save the server answered; true when its draft is still the open one. */
  function settleSave(): { current: boolean; edited: boolean } {
    const saving = state.saving;
    state.saving = undefined;
    return {
      current: saving !== undefined && saving.draft === state.configurationDraft,
      edited: saving !== undefined && saving.draft.edits !== saving.edits,
    };
  }

  /** The draft goes on from what was just saved, with the edits made meanwhile. */
  function continueFromSaved(name: string, scope: AgentScope, revision: string): void {
    const draft = state.configurationDraft;
    if (draft === undefined) return;
    draft.editingName = name;
    draft.revisions = { ...draft.revisions, [scope]: revision };
    configurationName.value = name;
    configurationName.readOnly = true;
    configurationFormTitle.textContent = `Edit ${name}`;
    hideConfigurationNotice();
    hideConfigurationConflict();
    updateConfigurationPreview();
  }

  function closeConfigurationForm(): void {
    state.configurationDraft = undefined;
    chosenScope = undefined;
    syncConfigurationListVisibility();
    pendingState.editorOpen = undefined;
    pendingState.useCurrent = false;
    configurationForm.hidden = true;
    hideRawView();
    configurationRawRefusal.hidden = true;
    hideConfigurationNotice();
    hideConfigurationConflict();
    if (configurationScope.value !== preselectedScope()) configurationScope.value = preselectedScope();
  }

  function hideRemovalPlan(): void {
    state.pendingRemovalPlan = undefined;
    configurationRemoval.replaceChildren();
    configurationRemoval.hidden = true;
  }

  async function refreshConfiguration(): Promise<void> {
    const selection = ctx.session.selection;
    if (selection.kind !== "present") {
      requestManagement();
      return;
    }
    const projectId = selection.projectId;
    try {
      const response = await ctx.http(`/api/projects/${encodeURIComponent(projectId)}/configuration`);
      if (!response.ok) {
        setConfigurationStatus(`Refused: configuration unavailable (${response.status})`, "refused");
        return;
      }
      const body = await response.json() as {
        entries: ConfigurationEntry[];
        advertisedOptions?: unknown;
        store?: { state?: unknown };
        diagnostics?: unknown;
      };
      const existing = configurationFacts.get(projectId);
      const entries = Array.isArray(body.entries) ? body.entries : [];
      const diagnostics = Array.isArray(body.diagnostics) ? body.diagnostics.filter((line): line is string => typeof line === "string") : [];
      const advertisedOptions = parseAdvertisedOptions(body.advertisedOptions);
      rememberManagementEntries(projectId, entries);
      configurationFacts.set(projectId, {
        revision: existing?.revision ?? "",
        entries,
        storeState: body.store?.state === "error" ? "error" : "ready",
        diagnostics,
        ...(advertisedOptions !== undefined ? { advertisedOptions } : {}),
      });
      renderConfigurationList();
    } catch {
      setConfigurationStatus("Refused: configuration request failed", "refused");
    }
  }

  /** Binding the connection subscribes this tab to that project's
   * broadcasts. Only the selected project can ever be bound. */
  function bindConfiguration(): void {
    ctx.postToHost({ command: "configuration/read" });
  }

  function applyConfigurationPreselect(): void {
    if (state.configurationDraft === undefined) configurationScope.value = preselectedScope();
  }

  const configurationFrameHandlers = createConfigurationFrameHandlers({
    ctx,
    configurationFacts,
    state,
    pending: pendingState,
    rememberManagementEntries,
    renderConfigurationList,
    openConfigurationEditor,
    useCurrentConfigurationValue,
    closeConfigurationForm,
    setConfigurationStatus,
    syncConfigurationChangedNotice,
    settleSave,
    continueFromSaved,
    updateConfigurationPreview,
    renderRejectedRemoval,
    renderConfigurationConflict,
    renderRemovalPlan,
    hideRemovalPlan,
    renderRemovalPartial,
    refreshConfiguration,
    currentConfigurationFacts,
  });

  function openAgentManagement(): void {
    if (shell.drawerKey() === "agent-management") {
      configurationScope.focus();
      return;
    }
    ctx.openDrawer("agent-management");
    configurationScope.focus();
  }

  function mount(): void {
    ctx.drawerHome.append(configurationShell);
    shell.registerDrawer("agent-management", "Agent management", configurationShell);
    argsEditor.mount(configurationArgsHost as unknown as { appendChild(child: unknown): unknown });

    configurationScope.addEventListener("change", () => {
      if (state.configurationDraft !== undefined) {
        markEdited(state.configurationDraft);
        updateConfigurationPreview();
      } else {
        chosenScope = { projectId: selectedFactsKey(), scope: configurationScope.value === "project" ? "project" : "global" };
      }
    });

    configurationAdd.addEventListener("click", () => openConfigurationEditor());

    configurationForm.addEventListener("input", () => {
      markEdited(state.configurationDraft);
      updateConfigurationPreview();
    });
    configurationArgsHost.addEventListener("click", () => {
      markEdited(state.configurationDraft);
      updateConfigurationPreview();
    });
    configurationArgsHost.addEventListener("input", () => {
      markEdited(state.configurationDraft);
      updateConfigurationPreview();
    });
    configurationEnvAdd.addEventListener("click", () => {
      if (state.configurationDraft === undefined) return;
      appendEnvRow("", "");
      markEdited(state.configurationDraft);
    });
    configurationHiddenOptions.addEventListener("change", () => {
      markEdited(state.configurationDraft);
      updateConfigurationPreview();
    });
    configurationHiddenExtra.addEventListener("input", () => {
      markEdited(state.configurationDraft);
      updateConfigurationPreview();
    });
    configurationRawToggle.addEventListener("click", () => {
      if (!configurationRaw.hidden) {
        hideRawView();
        return;
      }
      reopenRawView();
    });
    configurationRawApply.addEventListener("click", applyRawJson);
    configurationForm.addEventListener("submit", event => {
      event.preventDefault();
      submitConfiguration();
    });
    configurationCancel.addEventListener("click", () => {
      closeConfigurationForm();
      setConfigurationStatus("", "");
    });
  }

  function openInDrawer(): void {
    chosenScope = undefined;
    applyConfigurationPreselect();
    renderConfigurationList();
    bindConfiguration();
    void refreshConfiguration();
  }

  function isOpen(): boolean {
    return shell.drawerKey() === "agent-management";
  }

  function setAuthorized(authorized: boolean): void {
    configurationShell.hidden = !authorized;
  }

  function onDisconnected(): void {
    const pendingEditor = pendingState.editorOpen !== undefined;
    const hadPlan = state.pendingRemovalPlan !== undefined;
    pendingState.editorOpen = undefined;
    pendingState.useCurrent = false;
    state.saving = undefined;
    if (pendingEditor) closeConfigurationForm();
    if (hadPlan) hideRemovalPlan();
    if (pendingEditor || pendingStatus || hadPlan) setConfigurationStatus(COPY.lost, "refused");
  }

  const frames = frameTable("early", configurationFrameHandlers);

  return {
    mount,
    handleMessage: frame => frames.get(frame.t)?.handle(frame),
    frames,
    open: openAgentManagement,
    openInDrawer,
    applyPreselect: applyConfigurationPreselect,
    refresh: refreshConfiguration,
    isOpen,
    hasUnsavedEdits: () => state.configurationDraft?.dirty === true,
    scopeForAgent,
    setAuthorized,
    onDisconnected,
  };
}
