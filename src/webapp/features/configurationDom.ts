// The agent-management form DOM builders: element creation, ids, labels and
// append order; no listeners.

export type ConfigurationDom = {
  readonly configurationShell: HTMLElement;
  readonly configurationPanel: HTMLElement;
  readonly configurationHeading: HTMLHeadingElement;
  readonly configurationHint: HTMLParagraphElement;
  readonly configurationStatus: HTMLParagraphElement;
  readonly configurationNotice: HTMLParagraphElement;
  readonly configurationStoreNotice: HTMLParagraphElement;
  readonly configurationScopeLabel: HTMLLabelElement;
  readonly configurationScope: HTMLSelectElement;
  readonly configurationAdd: HTMLButtonElement;
  readonly configurationList: HTMLUListElement;
  readonly configurationEmpty: HTMLParagraphElement;
  readonly configurationRemoval: HTMLElement;
  readonly configurationForm: HTMLFormElement;
  readonly configurationFormTitle: HTMLParagraphElement;
  readonly configurationNameLabel: HTMLLabelElement;
  readonly configurationName: HTMLInputElement;
  readonly configurationDisplayLabel: HTMLLabelElement;
  readonly configurationDisplayName: HTMLInputElement;
  readonly configurationCommandLabel: HTMLLabelElement;
  readonly configurationCommand: HTMLInputElement;
  readonly configurationProtocolLabel: HTMLLabelElement;
  readonly configurationProtocol: HTMLSelectElement;
  readonly configurationProtocolHint: HTMLParagraphElement;
  readonly configurationArgsLabel: HTMLParagraphElement;
  readonly configurationArgsHost: HTMLDivElement;
  readonly configurationEnvLabel: HTMLParagraphElement;
  readonly configurationEnv: HTMLDivElement;
  readonly configurationEnvAdd: HTMLButtonElement;
  readonly configurationHiddenFieldset: HTMLFieldSetElement;
  readonly configurationHiddenLegend: HTMLLegendElement;
  readonly configurationHiddenHint: HTMLParagraphElement;
  readonly configurationHiddenOptions: HTMLDivElement;
  readonly configurationHiddenExtraLabel: HTMLLabelElement;
  readonly configurationHiddenExtra: HTMLTextAreaElement;
  readonly configurationPreview: HTMLParagraphElement;
  readonly configurationRawToggle: HTMLButtonElement;
  readonly configurationRaw: HTMLTextAreaElement;
  readonly configurationRawApply: HTMLButtonElement;
  readonly configurationRawRefusal: HTMLParagraphElement;
  readonly configurationConflict: HTMLElement;
  readonly configurationSave: HTMLButtonElement;
  readonly configurationCancel: HTMLButtonElement;
};

export function buildConfigurationDom(): ConfigurationDom {
  const configurationShell = document.createElement("section");
  configurationShell.id = "configuration-shell";
  configurationShell.hidden = true;

  const configurationPanel = document.createElement("section");
  configurationPanel.id = "configuration-panel";
  configurationPanel.setAttribute("aria-labelledby", "configuration-heading");

  const configurationHeading = document.createElement("h3");
  configurationHeading.id = "configuration-heading";
  configurationHeading.textContent = "Agent definitions";

  const configurationHint = document.createElement("p");
  configurationHint.className = "configuration-hint";
  configurationHint.textContent = "Global definitions apply to every project; a project override wins for this project.";

  const configurationStatus = document.createElement("p");
  configurationStatus.id = "configuration-status";
  configurationStatus.dataset.result = "";

  const configurationNotice = document.createElement("p");
  configurationNotice.id = "configuration-notice";
  configurationNotice.hidden = true;

  const configurationStoreNotice = document.createElement("p");
  configurationStoreNotice.id = "configuration-store-notice";
  configurationStoreNotice.hidden = true;

  const configurationScopeLabel = document.createElement("label");
  configurationScopeLabel.htmlFor = "configuration-scope";
  configurationScopeLabel.textContent = "Save scope";
  const configurationScope = document.createElement("select");
  configurationScope.id = "configuration-scope";
  for (const [value, label] of [["global", "Global"], ["project", "This project"]] as const) {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = label;
    configurationScope.append(option);
  }
  configurationScope.value = "global";

  const configurationAdd = document.createElement("button");
  configurationAdd.id = "configuration-add";
  configurationAdd.type = "button";
  configurationAdd.textContent = "Add agent";

  const configurationList = document.createElement("ul");
  configurationList.id = "configuration-agent-definitions";

  const configurationEmpty = document.createElement("p");
  configurationEmpty.id = "configuration-empty";
  configurationEmpty.hidden = true;

  const configurationRemoval = document.createElement("section");
  configurationRemoval.id = "configuration-removal";
  configurationRemoval.hidden = true;

  const configurationForm = document.createElement("form");
  configurationForm.id = "configuration-form";
  configurationForm.hidden = true;

  const configurationFormTitle = document.createElement("p");
  configurationFormTitle.id = "configuration-form-title";

  const configurationNameLabel = document.createElement("label");
  configurationNameLabel.htmlFor = "configuration-name";
  configurationNameLabel.textContent = "Name";
  const configurationName = document.createElement("input");
  configurationName.id = "configuration-name";
  configurationName.type = "text";
  configurationName.autocomplete = "off";

  const configurationDisplayLabel = document.createElement("label");
  configurationDisplayLabel.htmlFor = "configuration-display-name";
  configurationDisplayLabel.textContent = "Display name";
  const configurationDisplayName = document.createElement("input");
  configurationDisplayName.id = "configuration-display-name";
  configurationDisplayName.type = "text";
  configurationDisplayName.autocomplete = "off";

  const configurationCommandLabel = document.createElement("label");
  configurationCommandLabel.htmlFor = "configuration-command";
  configurationCommandLabel.textContent = "Command";
  const configurationCommand = document.createElement("input");
  configurationCommand.id = "configuration-command";
  configurationCommand.type = "text";
  configurationCommand.autocomplete = "off";

  const configurationProtocolLabel = document.createElement("label");
  configurationProtocolLabel.htmlFor = "configuration-protocol";
  configurationProtocolLabel.textContent = "ACP protocol";
  const configurationProtocol = document.createElement("select");
  configurationProtocol.id = "configuration-protocol";
  for (const [value, label] of [
    ["v1", "ACP v1"],
    ["v2", "ACP v2"],
    ["auto", "Auto"],
  ] as const) {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = label;
    configurationProtocol.append(option);
  }
  configurationProtocol.value = "v1";
  const configurationProtocolHint = document.createElement("p");
  configurationProtocolHint.id = "configuration-protocol-hint";
  configurationProtocolHint.className = "configuration-hint";
  configurationProtocolHint.textContent = "Auto tries ACP v2 and reconnects with ACP v1 when the agent only speaks v1.";

  const configurationArgsLabel = document.createElement("p");
  configurationArgsLabel.textContent = "Arguments";
  const configurationArgsHost = document.createElement("div");
  configurationArgsHost.id = "configuration-args";

  const configurationEnvLabel = document.createElement("p");
  configurationEnvLabel.textContent = "Environment";
  const configurationEnv = document.createElement("div");
  configurationEnv.id = "configuration-env";
  const configurationEnvAdd = document.createElement("button");
  configurationEnvAdd.id = "configuration-env-add";
  configurationEnvAdd.type = "button";
  configurationEnvAdd.textContent = "Add environment value";

  const configurationHiddenFieldset = document.createElement("fieldset");
  configurationHiddenFieldset.id = "configuration-hidden-options-fieldset";
  configurationHiddenFieldset.className = "configuration-hidden-options";
  const configurationHiddenLegend = document.createElement("legend");
  configurationHiddenLegend.textContent = "Hidden options";
  const configurationHiddenHint = document.createElement("p");
  configurationHiddenHint.id = "configuration-hidden-options-hint";
  configurationHiddenHint.className = "configuration-hint";
  configurationHiddenHint.textContent = "Session option ids hidden from this agent's chat options UI. Display only — the agent keeps each option's current value. Use \"mode\" for the mode selector; separate other ids with commas or newlines.";
  const configurationHiddenOptions = document.createElement("div");
  configurationHiddenOptions.id = "configuration-hidden-options";
  configurationHiddenOptions.setAttribute("aria-describedby", "configuration-hidden-options-hint");
  const configurationHiddenExtraLabel = document.createElement("label");
  configurationHiddenExtraLabel.htmlFor = "configuration-hidden-options-extra";
  configurationHiddenExtraLabel.textContent = "Other option ids";
  const configurationHiddenExtra = document.createElement("textarea");
  configurationHiddenExtra.id = "configuration-hidden-options-extra";
  configurationHiddenExtra.rows = 2;
  configurationHiddenExtra.placeholder = "option-id, another-id";
  configurationHiddenExtra.setAttribute("aria-describedby", "configuration-hidden-options-hint");
  configurationHiddenFieldset.append(
    configurationHiddenLegend,
    configurationHiddenHint,
    configurationHiddenOptions,
    configurationHiddenExtraLabel,
    configurationHiddenExtra,
  );

  const configurationPreview = document.createElement("p");
  configurationPreview.id = "configuration-preview";

  const configurationRawToggle = document.createElement("button");
  configurationRawToggle.id = "configuration-raw-toggle";
  configurationRawToggle.type = "button";
  configurationRawToggle.textContent = "Edit as raw JSON";
  configurationRawToggle.setAttribute("aria-controls", "configuration-raw");
  configurationRawToggle.setAttribute("aria-expanded", "false");
  const configurationRaw = document.createElement("textarea");
  configurationRaw.id = "configuration-raw";
  configurationRaw.hidden = true;
  const configurationRawApply = document.createElement("button");
  configurationRawApply.id = "configuration-raw-apply";
  configurationRawApply.type = "button";
  configurationRawApply.textContent = "Apply raw JSON";
  configurationRawApply.hidden = true;
  const configurationRawRefusal = document.createElement("p");
  configurationRawRefusal.id = "configuration-raw-refusal";
  configurationRawRefusal.hidden = true;

  const configurationConflict = document.createElement("section");
  configurationConflict.id = "configuration-conflict";
  configurationConflict.hidden = true;

  const configurationSave = document.createElement("button");
  configurationSave.id = "configuration-save";
  configurationSave.type = "submit";
  configurationSave.textContent = "Save agent";
  const configurationCancel = document.createElement("button");
  configurationCancel.id = "configuration-cancel";
  configurationCancel.type = "button";
  configurationCancel.textContent = "Cancel";

  configurationForm.append(
    configurationFormTitle,
    configurationNameLabel, configurationName,
    configurationDisplayLabel, configurationDisplayName,
    configurationCommandLabel, configurationCommand,
    configurationProtocolLabel, configurationProtocol, configurationProtocolHint,
    configurationArgsLabel, configurationArgsHost,
    configurationEnvLabel, configurationEnv, configurationEnvAdd,
    configurationHiddenFieldset,
    configurationPreview,
    configurationRawToggle, configurationRaw, configurationRawApply, configurationRawRefusal,
    configurationConflict,
    configurationSave, configurationCancel,
  );
  configurationPanel.append(
    configurationHeading,
    configurationHint,
    configurationStatus,
    configurationNotice,
    configurationStoreNotice,
    // The scope selector precedes every add/edit: it is above both controls.
    configurationScopeLabel, configurationScope,
    configurationAdd,
    configurationEmpty,
    configurationList,
    configurationRemoval,
    configurationForm,
  );
  configurationShell.append(configurationPanel);
  return {
    configurationShell,
    configurationPanel,
    configurationHeading,
    configurationHint,
    configurationStatus,
    configurationNotice,
    configurationStoreNotice,
    configurationScopeLabel,
    configurationScope,
    configurationAdd,
    configurationList,
    configurationEmpty,
    configurationRemoval,
    configurationForm,
    configurationFormTitle,
    configurationNameLabel,
    configurationName,
    configurationDisplayLabel,
    configurationDisplayName,
    configurationCommandLabel,
    configurationCommand,
    configurationProtocolLabel,
    configurationProtocol,
    configurationProtocolHint,
    configurationArgsLabel,
    configurationArgsHost,
    configurationEnvLabel,
    configurationEnv,
    configurationEnvAdd,
    configurationHiddenFieldset,
    configurationHiddenLegend,
    configurationHiddenHint,
    configurationHiddenOptions,
    configurationHiddenExtraLabel,
    configurationHiddenExtra,
    configurationPreview,
    configurationRawToggle,
    configurationRaw,
    configurationRawApply,
    configurationRawRefusal,
    configurationConflict,
    configurationSave,
    configurationCancel,
  };
}
