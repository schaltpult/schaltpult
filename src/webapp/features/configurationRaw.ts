// The raw JSON editor: the elements, draft state and form callbacks arrive as
// the port; raw text is validated before it is applied to the form.

import { agentDefinitionToManagementForm, rawJsonToManagementForm, validateLiteralAgentForm } from "../../discovery/agentConfig.js";
import type { ArgumentListEditor } from "../../webview/argumentList.js";
import type { AgentDefinition, ConfigurationEntry } from "../../presentation/agentManagement.js";
import type { ConfigurationViewState } from "./configurationView.js";

export type ConfigurationRawCtx = {
  readonly state: ConfigurationViewState;
  readonly configurationRaw: HTMLTextAreaElement;
  readonly configurationRawApply: HTMLButtonElement;
  readonly configurationRawToggle: HTMLButtonElement;
  readonly configurationRawRefusal: HTMLParagraphElement;
  readonly configurationName: HTMLInputElement;
  readonly configurationDisplayName: HTMLInputElement;
  readonly configurationCommand: HTMLInputElement;
  readonly configurationProtocol: HTMLSelectElement;
  readonly argsEditor: ArgumentListEditor;
  readEnvRows(): { env: Record<string, string>; error?: string };
  readHiddenOptions(): string[];
  renderEnvRows(env: Record<string, string>): void;
  renderHiddenOptions(agentName: string | undefined, hidden: readonly string[]): void;
  setConfigurationStatus(text: string, result: string): void;
  updateConfigurationPreview(): void;
};

export type ConfigurationRaw = {
  showRawView(): void;
  hideRawView(): void;
  openRawView(entry?: ConfigurationEntry): void;
  /** Replace the raw text with the current value without opening the raw view. */
  refreshRawView(definition: AgentDefinition, agentName: string): void;
  applyRawJson(): void;
};

export function createConfigurationRaw(port: ConfigurationRawCtx): ConfigurationRaw {
  const {
    state, configurationRaw, configurationRawApply, configurationRawToggle, configurationRawRefusal,
    configurationName, configurationDisplayName, configurationCommand, configurationProtocol, argsEditor,
    readEnvRows, readHiddenOptions, renderEnvRows, renderHiddenOptions, setConfigurationStatus,
    updateConfigurationPreview,
  } = port;

  function showRawView(): void {
    configurationRaw.hidden = false;
    configurationRawApply.hidden = false;
    configurationRawToggle.textContent = "Hide raw JSON";
    configurationRawToggle.setAttribute("aria-expanded", "true");
  }

  function hideRawView(): void {
    configurationRaw.hidden = true;
    configurationRawApply.hidden = true;
    configurationRawToggle.textContent = "Edit as raw JSON";
    configurationRawToggle.setAttribute("aria-expanded", "false");
  }

  function refreshRawView(definition: AgentDefinition, agentName: string): void {
    const values = agentDefinitionToManagementForm(definition);
    const payload = values.ok
      ? { ...values.values, name: agentName }
      : { ...definition, name: agentName };
    configurationRaw.value = JSON.stringify(payload, null, 2);
  }

  function openRawView(entry?: ConfigurationEntry): void {
    if (entry === undefined) {
      configurationRaw.value = JSON.stringify({ name: configurationName.value, displayName: configurationDisplayName.value, command: configurationCommand.value, args: argsEditor.read(), env: readEnvRows().env, protocol: configurationProtocol.value, hiddenOptions: readHiddenOptions() }, null, 2);
    } else {
      refreshRawView(entry.agentDefinition, entry.name);
    }
    showRawView();
  }

  function refuseRawJson(text: string): void {
    configurationRawRefusal.hidden = false;
    configurationRawRefusal.textContent = text;
  }

  function applyRawJson(): void {
    if (state.configurationDraft === undefined) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(configurationRaw.value);
    } catch (error) {
      refuseRawJson(`Refused: raw JSON is not valid (${error instanceof Error ? error.message : String(error)}).`);
      return;
    }
    const editingName = state.configurationDraft.editingName;
    const projected = rawJsonToManagementForm(parsed, {
      fallbackName: editingName ?? configurationName.value,
      // An edited definition keeps its name; a new one takes it from the text.
      ...(editingName !== null ? { pinnedName: editingName } : {}),
    });
    if (!projected.ok) {
      refuseRawJson(`Refused: ${projected.error}.`);
      return;
    }
    // Same literal rules as the structured form — a lossy vector never commits.
    const verdict = validateLiteralAgentForm(projected.values);
    if (!verdict.ok) {
      refuseRawJson(`Refused: ${Object.values(verdict.errors).filter(Boolean).join("; ")}.`);
      return;
    }
    const values = projected.values;
    configurationName.value = values.name;
    configurationDisplayName.value = values.displayName;
    configurationCommand.value = values.command;
    configurationProtocol.value = values.protocol;
    argsEditor.update(values.args);
    renderEnvRows(values.env);
    renderHiddenOptions(values.name, values.hiddenOptions ?? []);
    state.configurationDraft.dirty = true;
    configurationRawRefusal.hidden = true;
    hideRawView();
    setConfigurationStatus("Raw JSON applied — review and save.", "applied");
    updateConfigurationPreview();
  }

  return { showRawView, hideRawView, openRawView, refreshRawView, applyRawJson };
}
