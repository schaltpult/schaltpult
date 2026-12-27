// The raw JSON editor: the elements, draft state and form callbacks arrive as
// the port; raw text is validated before it is applied to the form.

import { agentDefinitionToManagementForm, rawJsonToManagementForm, validateLiteralAgentForm } from "../../discovery/agentConfig.js";
import type { ArgumentListEditor } from "../../webview/argumentList.js";
import type { AgentDefinition, ConfigurationEntry } from "../../presentation/agentManagement.js";
import { markEdited, type ConfigurationViewState } from "./configurationView.js";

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
  /** Keeps typed text; text nobody changed follows the form. */
  reopenRawView(): void;
  hideRawView(): void;
  openRawView(entry?: ConfigurationEntry): void;
  /** Replace the raw text with the current value without opening the raw view. */
  refreshRawView(definition: AgentDefinition, agentName: string): void;
  /** False when the text was refused; the reason stays beside it. */
  applyRawJson(): boolean;
  /** Drops the text, for a new draft. */
  clearRawView(): void;
  /** What a save has to do with the raw text: nothing, apply it first, or let the user choose. */
  pendingRawEdits(): "none" | "apply" | "both";
};

export function createConfigurationRaw(port: ConfigurationRawCtx): ConfigurationRaw {
  const {
    state, configurationRaw, configurationRawApply, configurationRawToggle, configurationRawRefusal,
    configurationName, configurationDisplayName, configurationCommand, configurationProtocol, argsEditor,
    readEnvRows, readHiddenOptions, renderEnvRows, renderHiddenOptions, setConfigurationStatus,
    updateConfigurationPreview,
  } = port;

  /** The text as last written here, and the form it came from: what differs was typed. */
  let written = { text: "", form: "" };

  const formText = (): string => JSON.stringify({ name: configurationName.value, displayName: configurationDisplayName.value, command: configurationCommand.value, args: argsEditor.read(), env: readEnvRows().env, protocol: configurationProtocol.value, hiddenOptions: readHiddenOptions() }, null, 2);

  function writeRaw(text: string): void {
    configurationRaw.value = text;
    written = { text, form: formText() };
  }

  function pendingRawEdits(): "none" | "apply" | "both" {
    if (configurationRaw.value.trim() === "" || configurationRaw.value === written.text) return "none";
    return formText() === written.form ? "apply" : "both";
  }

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
    writeRaw(JSON.stringify(payload, null, 2));
  }

  function openRawView(entry?: ConfigurationEntry): void {
    if (entry === undefined) {
      writeRaw(formText());
    } else {
      refreshRawView(entry.agentDefinition, entry.name);
    }
    showRawView();
  }

  function reopenRawView(): void {
    const typed = configurationRaw.value.trim() !== "" && configurationRaw.value !== written.text;
    if (typed || (configurationRaw.value !== "" && formText() === written.form)) showRawView();
    else openRawView();
  }

  function refuseRawJson(text: string): void {
    configurationRawRefusal.hidden = false;
    configurationRawRefusal.textContent = text;
  }

  function applyRawJson(): boolean {
    if (state.configurationDraft === undefined) return false;
    let parsed: unknown;
    try {
      parsed = JSON.parse(configurationRaw.value);
    } catch (error) {
      refuseRawJson(`Refused: raw JSON is not valid (${error instanceof Error ? error.message : String(error)}).`);
      return false;
    }
    const editingName = state.configurationDraft.editingName;
    const projected = rawJsonToManagementForm(parsed, {
      fallbackName: editingName ?? configurationName.value,
      // An edited definition keeps its name; a new one takes it from the text.
      ...(editingName !== null ? { pinnedName: editingName } : {}),
    });
    if (!projected.ok) {
      refuseRawJson(`Refused: ${projected.error}.`);
      return false;
    }
    // Same literal rules as the structured form — a lossy vector never commits.
    const verdict = validateLiteralAgentForm(projected.values);
    if (!verdict.ok) {
      refuseRawJson(`Refused: ${Object.values(verdict.errors).filter(Boolean).join("; ")}.`);
      return false;
    }
    const values = projected.values;
    configurationName.value = values.name;
    configurationDisplayName.value = values.displayName;
    configurationCommand.value = values.command;
    configurationProtocol.value = values.protocol;
    argsEditor.update(values.args);
    renderEnvRows(values.env);
    renderHiddenOptions(values.name, values.hiddenOptions ?? []);
    markEdited(state.configurationDraft);
    written = { text: configurationRaw.value, form: formText() };
    configurationRawRefusal.hidden = true;
    hideRawView();
    setConfigurationStatus("Raw JSON applied — review and save.", "applied");
    updateConfigurationPreview();
    return true;
  }

  return { reopenRawView, hideRawView, openRawView, refreshRawView, applyRawJson, clearRawView: () => writeRaw(""), pendingRawEdits };
}
