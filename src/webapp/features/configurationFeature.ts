// 8F3: the agent-management drawer out of main.ts. The moved bodies are
// the pre-split text; only module-scope reads became `ctx.*`. No module-scope
// mutable state.

import type { ClientHttp } from "../../client/ports.js";
import type { AgentProtocol } from "../../domain/agentProtocol.js";
import type { AdvertisedSessionOption } from "../../domain/acpProjection.js";
import {
  agentDefinitionFromForm,
  agentDefinitionToManagementForm,
  MANAGEMENT_FORM_CAPABILITIES,
  validateLiteralAgentForm,
  type ManagementFormValues,
} from "../../discovery/agentConfig.js";
import { createArgumentListEditor } from "../../webview/argumentList.js";
import { buildConfigurationDom } from "./configurationDom.js";
import { createConfigurationFrameHandlers, parseAdvertisedOptions, type ConfigurationPendingState } from "./configurationFrames.js";
import { createConfigurationRaw } from "./configurationRaw.js";
import { framesOf, type ShellFrameHandler } from "../../client/frameHandler.js";
import { GLOBAL_FACTS_KEY } from "../globalFacts.js";
import type { ShellController } from "../shell.js";
import { renderStatusChip } from "../statusChip.js";
import { isObjectLike } from "../../util/guards.js";
import {
  createConfigurationView,
  type AgentDefinition,
  type ConfigurationDraft,
  type ConfigurationEntry,
  type ConfigurationFacts,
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
  
  readonly session: Pick<ViewSessionState, "selection">;postToHost(message: Record<string, unknown>): void;
  showRefusal(reason: string): void;
  refreshLauncher(): void;
  openDrawer(key: "agent-management"): void;
};

export type ConfigurationFeature = {
  mount(): void;
  handleMessage(message: Record<string, unknown>): void;
  readonly frames: ReadonlyMap<string, ShellFrameHandler>;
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
};

export function agentDefinitionFromValues(values: ManagementFormValues): AgentDefinition {
  return agentDefinitionFromForm(values, MANAGEMENT_FORM_CAPABILITIES);
}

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
  const state: ConfigurationViewState = { configurationDraft: undefined, pendingRemovalPlan: undefined };
  const pendingState: ConfigurationPendingState = { editorOpen: undefined, useCurrent: false };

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

  function preselectedScope(): "global" | "project" {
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
    agentProtocolLabel,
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
  });

  const { showRawView, hideRawView, openRawView, applyRawJson } = createConfigurationRaw({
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
    // Own keys must survive verbatim, including "__proto__".
    const env: Record<string, string> = Object.create(null) as Record<string, string>;
    for (const row of state.configurationDraft?.envRows ?? []) {
      const key = row.key.value;
      if (key.length === 0) return { env, error: "Environment keys must not be empty" };
      if (Object.prototype.hasOwnProperty.call(env, key)) return { env, error: `Duplicate environment key \"${key}\"` };
      env[key] = row.value.value;
    }
    return { env };
  }

  function updateConfigurationPreview(): void {
    if (state.configurationDraft === undefined) return;
    const scope = configurationScope.value === "project" ? "This project" : "Global";
    const args = state.configurationDraft.argsEditor.read();
    const env = readEnvRows().env;
    const envKeys = Object.keys(env);
    const hidden = readHiddenOptions();
    const protocol = configurationProtocol.value as AgentProtocol;
    const facts = currentConfigurationFacts();
    const existing = facts?.entries.find(entry => entry.name === configurationName.value);
    // A global save still resolves to a project override when one exists.
    const effective = configurationScope.value === "project"
      ? "This project"
      : existing?.layers.project !== undefined ? "This project (project override wins)" : "Global";
    configurationPreview.textContent = `Will save a ${scope} agent definition: ${configurationCommand.value || "(no command yet)"}, ${agentProtocolLabel(protocol)}, ${args.length} argument(s)${envKeys.length > 0 ? `, ${envKeys.length} environment value(s)` : ""}${hidden.length > 0 ? `, ${hidden.length} hidden option(s)` : ""}. Effective after save: ${effective}.`;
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
      revisions: {
        global: entry?.layers.global?.revision ?? null,
        project: entry?.layers.project?.revision ?? null,
      },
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
    configurationRaw.value = "";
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


  function draftValues(): { values: ManagementFormValues; error?: string } {
    const envResult = readEnvRows();
    const values: ManagementFormValues = {
      name: configurationName.value,
      displayName: configurationDisplayName.value,
      command: configurationCommand.value,
      args: state.configurationDraft?.argsEditor.read() ?? [],
      env: envResult.env,
      protocol: configurationProtocol.value as AgentProtocol,
      hiddenOptions: readHiddenOptions(),
    };
    if (envResult.error !== undefined) return { values, error: envResult.error };
    const verdict = validateLiteralAgentForm(values);
    if (!verdict.ok) return { values, error: Object.values(verdict.errors).filter(Boolean).join("; ") };
    return { values };
  }

  function submitConfiguration(explicitRevision?: string | null): void {
    if (state.configurationDraft === undefined) return;
    if (ctx.session.selection.kind !== "present" && configurationScope.value !== "global") {
      setConfigurationStatus("Select a project before saving agent definitions.", "refused");
      return;
    }
    const { values, error } = draftValues();
    if (error !== undefined) {
      setConfigurationStatus(`Refused: ${error}`, "refused");
      return;
    }
    // Creation in the target layer is `null`; an edit compares against that
    // layer's own revision (never the effective entry of another layer).
    let expectedRevision: string | null;
    if (explicitRevision !== undefined) {
      expectedRevision = explicitRevision;
    } else {
      expectedRevision = state.configurationDraft.revisions[configurationScope.value === "project" ? "project" : "global"];
    }
    ctx.postToHost({
      command: "configuration/agent-definition-save",
      scope: configurationScope.value,
      name: values.name,
      agentDefinition: agentDefinitionFromValues(values),
      expectedRevision,
    });
    setConfigurationStatus("Saving…", "pending");
  }

  function useCurrentConfigurationValue(): void {
    if (state.configurationDraft === undefined || state.configurationDraft.editingName === null) {
      closeConfigurationForm();
      return;
    }
    const selection = ctx.session.selection;
    const projectId = selection.kind === "present" ? selection.projectId : GLOBAL_FACTS_KEY;
    const facts = currentConfigurationFacts();
    const effective = facts?.entries.find(candidate => candidate.name === state.configurationDraft!.editingName);
    if (effective === undefined) {
      closeConfigurationForm();
      setConfigurationStatus("This agent definition no longer exists — the draft was discarded.", "refused");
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
    applyEntryToForm(entry);
    state.configurationDraft.revisions = {
      global: entry.layers.global?.revision ?? null,
      project: entry.layers.project?.revision ?? null,
    };
    state.configurationDraft.dirty = false;
    hideConfigurationNotice();
    hideConfigurationConflict();
    setConfigurationStatus("Using the current value.", "current");
    updateConfigurationPreview();
  }

  function closeConfigurationForm(): void {
    state.configurationDraft = undefined;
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

  /** The projects whose durable grant write failed, if any. */
  function revokeFailureProjects(message: Record<string, unknown>): string[] {
    if (!Array.isArray(message.revokeFailures)) return [];
    return message.revokeFailures.flatMap(entry => {
      if (!isObjectLike(entry)) return [];
      const projectId = entry.projectId;
      return typeof projectId === "string" ? [projectId] : [];
    });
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

  /** Frames by `t`; each frame type has exactly one handler. */
  /** Frames by `t`; each frame type has exactly one handler. */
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
    showConfigurationChangedNotice,
    updateConfigurationPreview,
    renderRejectedRemoval,
    renderConfigurationConflict,
    renderRemovalPlan,
    hideRemovalPlan,
    renderRemovalPartial,
    refreshConfiguration,
    revokeFailureProjects,
  });

  function handleConfigurationMessage(message: Record<string, unknown>): void {
    configurationFrameHandlers.get(String(message.t))?.(message);
  }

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
        state.configurationDraft.dirty = true;
        updateConfigurationPreview();
      }
    });

    configurationAdd.addEventListener("click", () => openConfigurationEditor());

    configurationForm.addEventListener("input", () => {
      if (state.configurationDraft !== undefined) state.configurationDraft.dirty = true;
      updateConfigurationPreview();
    });
    configurationArgsHost.addEventListener("click", () => {
      if (state.configurationDraft !== undefined) state.configurationDraft.dirty = true;
      updateConfigurationPreview();
    });
    configurationArgsHost.addEventListener("input", () => {
      if (state.configurationDraft !== undefined) state.configurationDraft.dirty = true;
      updateConfigurationPreview();
    });
    configurationEnvAdd.addEventListener("click", () => {
      if (state.configurationDraft === undefined) return;
      appendEnvRow("", "");
      state.configurationDraft.dirty = true;
    });
    configurationHiddenOptions.addEventListener("change", () => {
      if (state.configurationDraft !== undefined) state.configurationDraft.dirty = true;
      updateConfigurationPreview();
    });
    configurationHiddenExtra.addEventListener("input", () => {
      if (state.configurationDraft !== undefined) state.configurationDraft.dirty = true;
      updateConfigurationPreview();
    });
    configurationRawToggle.addEventListener("click", () => {
      if (!configurationRaw.hidden) {
        hideRawView();
        return;
      }
      // Only the first open in a draft serializes the form; a reopen keeps the
      // typed text instead of discarding it.
      if (configurationRaw.value.length === 0) openRawView();
      else showRawView();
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

  const frames: ReadonlyMap<string, ShellFrameHandler> = framesOf(
    "early",
    handleConfigurationMessage,
    [
      "configuration/management",
      "configuration/effective",
      "configuration/saved",
      "configuration/rejected",
      "configuration/removal-plan",
      "configuration/removal-renewed",
      "configuration/removal-refused",
      "configuration/removal-complete",
      "configuration/removal-partial",
      "configuration/removal-inert",
      "configuration/removal-cancelled",
      "configuration/removed",
      "configuration/missing-agent-definition",
    ],
  );

  return {
    mount,
    handleMessage: handleConfigurationMessage,
    frames,
    open: openAgentManagement,
    openInDrawer,
    applyPreselect: applyConfigurationPreselect,
    refresh: refreshConfiguration,
    isOpen,
    hasUnsavedEdits: () => state.configurationDraft?.dirty === true,
    scopeForAgent,
    setAuthorized,
  };
}
