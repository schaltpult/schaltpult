// The add/edit agent form, doubling as the edit form when the host sends
// `editing` (copy only — the host owns all state and validates).

import type { EmitCommand } from "../wire/clientCommands.js";
import type { HostMessage } from "../wire/protocol.js";
import type { AgentLiteralFormValues } from "../discovery/agentConfig.js";
import type { AgentProtocol } from "../domain/agentProtocol.js";
import { createArgumentListEditor } from "./argumentList.js";
import { h } from "./dom.js";
import { COMMAND_COPY } from "../presentation/commandCopy.js";
import { errorLine, fieldWithError, select } from "./formControls.js";
import { AGENT_MANAGEMENT_COPY, PROTOCOL_HINT } from "../presentation/agentManagement.js";

export type AgentFormViewCtx = {
  byId(id: string): HTMLElement | null;
  readonly emit: EmitCommand;
  teardownChatSurface(): void;
};

export function createAgentFormView(ctx: AgentFormViewCtx): (m: Extract<HostMessage, { t: "view" }> & { view: "add-form" }) => void {
  return function renderAddForm(m): void {
    const app = ctx.byId("app")!;
    // Save-failure focus retention: scalar controls restore by id or data-role
    // (`byId` resolves both), argument rows by position after the full re-render.
    const focused = document.activeElement as HTMLElement | null;
    const prevFocusId = focused?.id || focused?.dataset?.role || "";
    const prevArgRow = focused?.closest?.(".arg-row") ?? null;
    const prevArgIndex = prevArgRow === null ? -1 : [...document.querySelectorAll(".arg-row")].indexOf(prevArgRow);
    ctx.teardownChatSurface();
    const literal = m.literalValues;
    const scalars = literal !== undefined
      ? { name: literal.name, displayName: literal.displayName, command: literal.command }
      : m.prefill ?? { name: "", displayName: "", command: "" };
    const errors = m.errors ?? {};
    const editing = m.editing;

    const title = h("div");
    title.textContent = editing !== undefined ? COMMAND_COPY["agents.editDefinition"].short : COMMAND_COPY["agents.addDefinition"].short;
    app.appendChild(title);

    const fields: { key: "name" | "displayName" | "command"; role: string; label: string; placeholder: string }[] = [
      { key: "name", role: "agent-form-name", label: "Name (settings key)", placeholder: "my-agent" },
      { key: "displayName", role: "agent-form-display-name", label: "Display name (optional)", placeholder: "My Agent" },
      { key: "command", role: "agent-form-command", label: "Command", placeholder: "npx" },
    ];
    const inputs: Partial<Record<"name" | "displayName" | "command", HTMLInputElement>> = {};
    for (const f of fields) {
      const input = h("input");
      input.value = scalars[f.key];
      input.placeholder = f.placeholder;
      input.dataset.role = f.role;
      inputs[f.key] = input;
      app.appendChild(fieldWithError(f.label, input, errors[f.key])); // inline error, values kept
    }

    // ACP protocol: stored as `protocol` on the agent definition. Edit mode shows
    // the stored value; new agents default to v1 (the host validates on submit).
    const protocolSelect = select(undefined, "agent-form-protocol", [["v1", "ACP v1"], ["v2", "ACP v2"], ["auto", "Auto"]] as const);
    protocolSelect.value = literal?.protocol ?? m.prefill?.protocol ?? "v1";
    const protocolHint = errorLine(PROTOCOL_HINT);
    const protocolRow = fieldWithError("ACP protocol", protocolSelect);
    protocolRow.appendChild(protocolHint);
    app.appendChild(protocolRow);

    // Literal argument list — one multiline box per argv entry, exact data.
    const argsCaption = h("div", "row"); // a label would press the first button on a click
    const argsCaptionText = h("div");
    argsCaptionText.textContent = "Arguments";
    argsCaptionText.id = "agent-form-args-caption";
    argsCaption.setAttribute("role", "group");
    argsCaption.setAttribute("aria-labelledby", argsCaptionText.id);
    argsCaption.appendChild(argsCaptionText);
    app.appendChild(argsCaption);
    const argsHost = h("div");
    argsCaption.appendChild(argsHost);
    const editor = createArgumentListEditor();
    editor.mount(argsHost);
    const inboundArgs = literal !== undefined ? literal.args : m.prefillArgs;
    const malformed =
      // Malformed inbound vector: reject — never guess rows from junk.
      inboundArgs !== undefined &&
      (!Array.isArray(inboundArgs) || inboundArgs.some((a) => typeof a !== "string"));
    editor.update(malformed ? [] : ((inboundArgs as string[] | undefined) ?? []));
    const argsError = errors.args;
    if (malformed) {
      argsCaption.appendChild(errorLine("The stored arguments cannot be shown — edit schaltpult.agents in Settings."));
    }
    if (!malformed && argsError !== undefined) {
      argsCaption.appendChild(errorLine(argsError)); // inline error, rows kept
    }

    if (m.overrideConfirm !== undefined) {
      const card = h("div", "consent");
      const text = h("div");
      text.textContent = `An agent named "${m.overrideConfirm.name}" already exists. Saving overrides the existing agent definition.`;
      const actions = h("div", "btn-row");
      const accept = h("button", "btn-primary");
      accept.textContent = "Override & save";
      accept.addEventListener("click", () => ctx.emit("agent-form/override-accept", { values: formValues() }));
      const cancel = h("button", "btn-secondary");
      cancel.textContent = AGENT_MANAGEMENT_COPY.cancel;
      cancel.addEventListener("click", () => {
        // Only the question goes; the form keeps what was typed.
        card.remove();
        ctx.emit("agent-form/override-cancel");
        save.focus();
      });
      actions.append(accept, cancel);
      card.append(text, actions);
      app.appendChild(card);
    }

    const actions = h("div", "btn-row");
    const back = h("button", "btn-secondary");
    back.textContent = "← Back";
    back.addEventListener("click", () => ctx.emit("agent-form/back"));
    const save = h("button", "btn-primary");
    save.dataset.role = "agent-form-save";
    save.textContent = "Save";
    save.addEventListener("click", () => {
      save.disabled = true; // duplicate-save guard while the host owns the write
      save.textContent = "Saving…";
      ctx.emit("agent-form/submit-argv", { values: formValues() });
    });
    actions.append(back, save);
    app.appendChild(actions);

    function formValues(): AgentLiteralFormValues {
      return {
        name: inputs.name!.value,
        displayName: inputs.displayName!.value,
        command: inputs.command!.value,
        args: editor.read(),
        protocol: protocolSelect.value as AgentProtocol,
      };
    }
    if (prevArgIndex >= 0) {
      app.querySelectorAll<HTMLTextAreaElement>(".arg-input")[prevArgIndex]?.focus();
    } else if (prevFocusId !== "") {
      const again = ctx.byId(prevFocusId);
      again?.focus();
    }
  };
}
