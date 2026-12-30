// 8F3: the agent-management drawer out of main.ts. The moved bodies are
// the pre-split text; only module-scope reads became `ctx.*`. No module-scope
// mutable state.

import { COMMAND_COPY } from "../../presentation/commandCopy.js";
import type { ServerFrame } from "../../wire/standaloneFrames.js";
import type { AgentProtocol } from "../../domain/agentProtocol.js";
import type { AdvertisedSessionOption } from "../../domain/acpProjection.js";
import {
  agentDefinitionToManagementForm,
  type ManagementFormValues,
} from "../../discovery/agentConfig.js";
import {
  AGENT_MANAGEMENT_COPY as COPY, readEnvironment, revisionsOf, savePreview, type AgentScope, type ConfigurationEntry, type ConfigurationFacts,
} from "../../presentation/agentManagement.js";
import {
  adoptionOf, createAgentDefinitionsCore, factsChangeOf,
  type AgentDefinitionsCore, type AgentDraftStore,
} from "../../client/agentDefinitions.js";
import { createArgumentListEditor } from "../../webview/argumentList.js";
import { buildConfigurationDom } from "./configurationDom.js";
import { createConfigurationFrameHandlers, parseAdvertisedOptions } from "./configurationFrames.js";
import { createConfigurationRaw } from "./configurationRaw.js";
import { frameTable, type ShellFrames } from "../../client/frameHandler.js";
import { GLOBAL_FACTS_KEY } from "../globalFacts.js";
import { renderStatusChip } from "../statusChip.js";
import { createConfigurationView, markEdited, type ConfigurationDraft, type ConfigurationViewState } from "./configurationView.js";
import type { ConfigurationFeatureCtx, ConfigurationPendingState, ConfigurationPort } from "./configurationPort.js";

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

  // The management projection is the ONLY env-bearing source for the editor.
  // Broadcasts are env-redacted and must never overwrite it.
  const managementEntries = new Map<string, Map<string, ConfigurationEntry>>();
  const state: ConfigurationViewState = { configurationDraft: undefined };
  const pendingState: ConfigurationPendingState = { editorOpen: undefined, useCurrent: false };
  let pendingStatus = false;
  let core: AgentDefinitionsCore<ConfigurationDraft>;

  const dom = buildConfigurationDom();
  const argsEditor = createArgumentListEditor();
  // The single port every part of the drawer reads; view and raw outputs are
  // merged in once those factories return.
  const port = {
    ctx,
    state,
    pending: pendingState,
    dom,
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
    requestRemoval,
    requestOverrideRemoval,
    readEnvRows,
    rememberManagementEntries,
    closeConfigurationForm,
    syncConfigurationChangedNotice,
    continueFromSaved,
  } as ConfigurationPort;
  const view = createConfigurationView(port);
  Object.assign(port, view);
  const raw = createConfigurationRaw(port);
  Object.assign(port, raw);
  const {
    applyFormValues,
    renderEnvRows,
    appendEnvRow,
    renderHiddenOptions,
    readHiddenOptions,
    showConfigurationChangedNotice,
    renderConfigurationList,
  } = view;
  const {
    reopenRawView,
    hideRawView,
    openRawView,
    refreshRawView,
    applyRawJson,
    clearRawView,
    pendingRawEdits,
  } = raw;

  function currentConfigurationFacts(): ConfigurationFacts | undefined {
    const selection = ctx.session.selection;
    return core.factsOf(selection.kind === "present" ? selection.projectId : GLOBAL_FACTS_KEY);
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


  const draftStore: AgentDraftStore<ConfigurationDraft> = {
    all: () => state.configurationDraft === undefined ? [] : [state.configurationDraft],
    get: key => {
      const draft = state.configurationDraft;
      return draft !== undefined && (draft.editingName ?? "") === key ? draft : undefined;
    },
    set: (key, draft) => { if ((draft.editingName ?? "") === key) state.configurationDraft = draft; },
    delete: key => {
      if (state.configurationDraft !== undefined && (state.configurationDraft.editingName ?? "") === key) state.configurationDraft = undefined;
    },
  };

  core = createAgentDefinitionsCore<ConfigurationDraft>({
    drafts: draftStore,
    post: message => ctx.postToHost(message),
    live: () => true,
    entryOf: name => currentConfigurationFacts()?.entries.find(entry => entry.name === name),
    nameOf: id => id,
    valuesOf: () => formValues(),
    envProblemOf: () => readEnvRows().error,
    applyValues: (draft, values, scope) => {
      dom.configurationName.value = draft.editingName ?? values.name;
      dom.configurationName.readOnly = draft.editingName !== null;
      applyFormValues(values, draft.editingName ?? values.name);
      dom.configurationScope.value = scope === "project" ? "project" : "global";
    },
    createDraft: (editingName, scope, revisions) => ({
      editingName, dirty: false, edits: 0, revisions, scope, saving: false, argsEditor, envRows: [],
    }),
    nameOfDraft: () => dom.configurationName.value,
    otherClient: "another tab",
    offlineNotice: "",
    adoptClean: false,
    guardPlanByName: false,
  });
  port.core = core;

  function scopeForAgent(agentKey: string): "global" | "project" | undefined {
    const selection = ctx.session.selection;
    if (selection.kind !== "present") return undefined;
    return core.factsOf(selection.projectId)?.entries.find(entry => entry.name === agentKey)?.scope;
  }
  function advertisedOptionsFor(agentName: string | undefined): readonly AdvertisedSessionOption[] {
    if (agentName === undefined || agentName.length === 0) return [];
    return currentConfigurationFacts()?.advertisedOptions?.[agentName] ?? [];
  }
  function setConfigurationStatus(text: string, result: string): void {
    pendingStatus = result === "pending";
    renderStatusChip(dom.configurationStatus, text, result);
  }

  function requestRemoval(name: string): void {
    core.askRemoval(name, "global");
    setConfigurationStatus(COPY.preparing, "pending");
  }

  function requestOverrideRemoval(entry: ConfigurationEntry): void {
    const revision = entry.layers.project?.revision;
    if (revision === undefined) return;
    core.beginOverride(entry.name, revision, entry.layers.global === undefined ? "none" : "global");
    setConfigurationStatus("Removing override…", "pending");
  }

  function hideConfigurationNotice(): void {
    dom.configurationNotice.replaceChildren();
    dom.configurationNotice.hidden = true;
  }

  function hideConfigurationConflict(): void {
    dom.configurationConflict.replaceChildren();
    dom.configurationConflict.hidden = true;
  }

  function readEnvRows(): { env: Record<string, string>; error?: string } {
    return readEnvironment((state.configurationDraft?.envRows ?? []).map(row => ({ key: row.key.value, value: row.value.value })));
  }

  const chosenFormScope = (): AgentScope => dom.configurationScope.value === "project" ? "project" : "global";

  function updateConfigurationPreview(): void {
    if (state.configurationDraft === undefined) return;
    const existing = currentConfigurationFacts()?.entries.find(entry => entry.name === dom.configurationName.value);
    dom.configurationPreview.textContent = savePreview(formValues(), chosenFormScope(), existing);
  }

  function applyEntryToForm(entry: ConfigurationEntry): string | undefined {
    // Set the name before projection: the raw fallback still needs it.
    dom.configurationName.value = entry.name;
    dom.configurationName.readOnly = true;
    const projection = agentDefinitionToManagementForm(entry.agentDefinition);
    if (!projection.ok) return projection.error;
    applyFormValues(projection.values, entry.name);
    dom.configurationScope.value = entry.scope === "project" ? "project" : "global";
    return undefined;
  }

  /** A draft replaces the list; only save or cancel brings the full set back. */
  function syncConfigurationListVisibility(): void {
    const editing = state.configurationDraft !== undefined;
    dom.configurationList.hidden = editing;
    dom.configurationEmpty.hidden = editing || (currentConfigurationFacts()?.entries.length ?? 0) !== 0;
  }

  function openConfigurationEditor(entry?: ConfigurationEntry, raw = false): void {
    // A new draft drops any read this draft would otherwise be overwritten by.
    pendingState.editorOpen = undefined;
    pendingState.useCurrent = false;
    const selection = ctx.session.selection;
    // The welcome surface authors the project-less global layer.
    const projectId = selection.kind === "present" ? selection.projectId : GLOBAL_FACTS_KEY;
    const draft: ConfigurationDraft = {
      editingName: entry?.name ?? null,
      dirty: false,
      edits: 0,
      revisions: revisionsOf(entry),
      scope: entry?.scope ?? preselectedScope(),
      saving: false,
      argsEditor,
      envRows: [],
    };
    state.configurationDraft = draft;
    syncConfigurationListVisibility();
    hideConfigurationNotice();
    hideConfigurationConflict();
    dom.configurationForm.hidden = true;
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
    dom.configurationDisplayName.value = "";
    dom.configurationCommand.value = "";
    dom.configurationProtocol.value = "v1";
    argsEditor.update([]);
    renderEnvRows({});
    renderHiddenOptions(undefined, []);
  }


  function showConfigurationEditor(entry: ConfigurationEntry | undefined, raw: boolean): void {
    dom.configurationForm.hidden = false;
    // A new draft never inherits the previous draft's raw text.
    clearRawView();
    hideRawView();
    dom.configurationRawRefusal.hidden = true;
    dom.configurationFormTitle.textContent = entry === undefined ? COMMAND_COPY["agents.addDefinition"].short : `Edit ${entry.name}`;
    dom.configurationName.readOnly = entry !== undefined;
    if (entry === undefined) {
      dom.configurationName.value = "";
      clearStructuredFields();
      dom.configurationScope.value = preselectedScope();
    } else {
      const failure = applyEntryToForm(entry);
      if (failure !== undefined) {
        // The structured form cannot represent this entry: refuse visibly and
        // offer the raw view (validated on apply before anything is written).
        // Its fields stay empty, so a structured save is refused — never lossy.
        clearStructuredFields();
        dom.configurationRawRefusal.hidden = false;
        dom.configurationRawRefusal.textContent = `The structured form cannot represent this agent definition (${failure}). Use raw JSON.`;
        openRawView(entry);
      } else if (raw) {
        openRawView(entry);
      }
    }
    updateConfigurationPreview();
  }


  function formValues(): ManagementFormValues {
    return {
      name: dom.configurationName.value,
      displayName: dom.configurationDisplayName.value,
      command: dom.configurationCommand.value,
      args: state.configurationDraft?.argsEditor.read() ?? [],
      env: readEnvRows().env,
      protocol: dom.configurationProtocol.value as AgentProtocol,
      hiddenOptions: readHiddenOptions(),
    };
  }

  function submitConfiguration(explicitRevision?: string | null): void {
    const draft = state.configurationDraft;
    // The first save moves the revision a second one would name.
    if (draft === undefined || core.saving() !== undefined) return;
    if (ctx.session.selection.kind !== "present" && dom.configurationScope.value !== "global") {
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
    const result = core.saveDraft(draft, { revision: explicitRevision, scope: chosenFormScope() });
    if (!result.ok) {
      if (result.kind === "refused") setConfigurationStatus(`Refused: ${result.problem}`, "refused");
      return;
    }
    setConfigurationStatus(COPY.saving, "pending");
  }

  function useCurrentConfigurationValue(): void {
    const draft = state.configurationDraft;
    if (draft === undefined) return;
    if (draft.editingName === null) {
      // A new agent has no stored value to go back to; what was typed stays.
      hideConfigurationNotice();
      hideConfigurationConflict();
      return;
    }
    const selection = ctx.session.selection;
    const projectId = selection.kind === "present" ? selection.projectId : GLOBAL_FACTS_KEY;
    const facts = currentConfigurationFacts();
    const effective = facts?.entries.find(candidate => candidate.name === draft.editingName);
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
    dom.configurationName.value = entry.name;
    dom.configurationName.readOnly = true;
    const outcome = adoptionOf(draft, entry);
    if (outcome.kind !== "adopted") {
      setConfigurationStatus(outcome.kind === "refused" ? outcome.problem : COPY.gone, "refused");
      return;
    }
    applyFormValues(outcome.values, entry.name);
    dom.configurationScope.value = outcome.scope === "project" ? "project" : "global";
    draft.revisions = outcome.revisions;
    draft.dirty = false;
    draft.edits += 1;
    refreshRawView(entry.agentDefinition, entry.name);
    hideConfigurationNotice();
    hideConfigurationConflict();
    setConfigurationStatus(COPY.usingCurrent, "current");
    updateConfigurationPreview();
  }

  /** Says so when the stored entry of an edited draft is not the one the draft started from. */
  function syncConfigurationChangedNotice(): void {
    const draft = state.configurationDraft;
    if (draft === undefined || draft.editingName === null || core.saving()?.draft === draft) return;
    const entry = currentConfigurationFacts()?.entries.find(candidate => candidate.name === draft.editingName);
    if (factsChangeOf(draft, entry, false) === "same") hideConfigurationNotice();
    else if (draft.dirty) showConfigurationChangedNotice();
  }

  /** The draft goes on from what was just saved, with the edits made meanwhile. */
  function continueFromSaved(name: string, scope: AgentScope, revision: string): void {
    const draft = state.configurationDraft;
    if (draft === undefined) return;
    core.applySavedContinuation(draft, name, scope, revision);
    dom.configurationName.value = name;
    dom.configurationName.readOnly = true;
    dom.configurationFormTitle.textContent = `Edit ${name}`;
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
    dom.configurationForm.hidden = true;
    hideRawView();
    dom.configurationRawRefusal.hidden = true;
    hideConfigurationNotice();
    hideConfigurationConflict();
    if (dom.configurationScope.value !== preselectedScope()) dom.configurationScope.value = preselectedScope();
  }

  function hideRemovalPlan(): void {
    core.dismissRemoval();
    dom.configurationRemoval.replaceChildren();
    dom.configurationRemoval.hidden = true;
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
      const existing = core.factsOf(projectId);
      const entries = Array.isArray(body.entries) ? body.entries : [];
      const diagnostics = Array.isArray(body.diagnostics) ? body.diagnostics.filter((line): line is string => typeof line === "string") : [];
      const advertisedOptions = parseAdvertisedOptions(body.advertisedOptions);
      rememberManagementEntries(projectId, entries);
      core.setFacts(projectId, {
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
    if (state.configurationDraft === undefined) dom.configurationScope.value = preselectedScope();
  }

  const configurationFrameHandlers = createConfigurationFrameHandlers(port);

  function openAgentManagement(): void {
    if (shell.drawerKey() === "agent-management") {
      dom.configurationScope.focus();
      return;
    }
    ctx.openDrawer("agent-management");
    dom.configurationScope.focus();
  }

  function mount(): void {
    ctx.drawerHome.append(dom.configurationShell);
    shell.registerDrawer("agent-management", COMMAND_COPY["panel.agentDefinitions"].label, dom.configurationShell, {
      onOpen: openInDrawer,
    });
    argsEditor.mount(dom.configurationArgsHost as unknown as { appendChild(child: unknown): unknown });

    dom.configurationScope.addEventListener("change", () => {
      if (state.configurationDraft !== undefined) {
        state.configurationDraft.scope = dom.configurationScope.value === "project" ? "project" : "global";
        markEdited(state.configurationDraft);
        updateConfigurationPreview();
      } else {
        chosenScope = { projectId: selectedFactsKey(), scope: dom.configurationScope.value === "project" ? "project" : "global" };
      }
    });

    dom.configurationAdd.addEventListener("click", () => openConfigurationEditor());

    dom.configurationForm.addEventListener("input", () => {
      markEdited(state.configurationDraft);
      updateConfigurationPreview();
    });
    dom.configurationArgsHost.addEventListener("click", () => {
      markEdited(state.configurationDraft);
      updateConfigurationPreview();
    });
    dom.configurationArgsHost.addEventListener("input", () => {
      markEdited(state.configurationDraft);
      updateConfigurationPreview();
    });
    dom.configurationEnvAdd.addEventListener("click", () => {
      if (state.configurationDraft === undefined) return;
      appendEnvRow("", "");
      markEdited(state.configurationDraft);
    });
    dom.configurationHiddenOptions.addEventListener("change", () => {
      markEdited(state.configurationDraft);
      updateConfigurationPreview();
    });
    dom.configurationHiddenExtra.addEventListener("input", () => {
      markEdited(state.configurationDraft);
      updateConfigurationPreview();
    });
    dom.configurationRawToggle.addEventListener("click", () => {
      if (!dom.configurationRaw.hidden) {
        hideRawView();
        return;
      }
      reopenRawView();
    });
    dom.configurationRawApply.addEventListener("click", applyRawJson);
    dom.configurationForm.addEventListener("submit", event => {
      event.preventDefault();
      submitConfiguration();
    });
    dom.configurationCancel.addEventListener("click", () => {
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
    dom.configurationShell.hidden = !authorized;
  }

  function onDisconnected(): void {
    const pendingEditor = pendingState.editorOpen !== undefined;
    const hadPlan = core.removalPlan() !== undefined;
    const hadRemoval = core.removal() !== undefined;
    pendingState.editorOpen = undefined;
    pendingState.useCurrent = false;
    core.disconnected();
    if (pendingEditor) closeConfigurationForm();
    if (hadPlan) hideRemovalPlan();
    else if (hadRemoval) core.dismissRemoval();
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
