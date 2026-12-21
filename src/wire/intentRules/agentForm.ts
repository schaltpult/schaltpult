// Agent add-form intent rules.
// Each rule runs after the validatePanelIntent preamble (shape, allow-list, child-target
// restriction, strict keys) and decides the per-command view and ownership policy.

import type { AgentLiteralFormValues } from "../../discovery/agentConfig.js";
import { isPlainObject } from "../../util/guards.js";
import { reject, type IntentRule } from "./shared.js";

export const agentFormSubmitArgv: IntentRule<"agent-form/submit-argv"> = (raw, state, { command }) => {
  // The literal-array save command — args is DATA, never
  // shell syntax. Shape gate here (view ownership + every element a
  // string); content rules live in validateLiteralAgentForm at the write.
  if (state.view !== "add-form") return reject("agent-form/submit-argv outside the add-form view");
  const values = raw.values;
  if (!isPlainObject(values)) return reject("malformed values");
  for (const field of ["name", "displayName", "command"] as const) {
    if (typeof values[field] !== "string") return reject(`non-string ${field}`);
  }
  if (!Array.isArray(values.args)) return reject("non-array args");
  for (const element of values.args) {
    if (typeof element !== "string") return reject("non-string args element");
  }
  return {
    accepted: true,
    intent: {
      command,
      values: values as unknown as AgentLiteralFormValues,
    },
  };
};

export const agentFormOverrideAccept: IntentRule<"agent-form/override-accept"> = (_raw, state, { command }) => {
  if (state.view !== "add-form") return reject("agent-form/override-accept outside the add-form view");
  if (state.pendingForm === undefined) {
    return reject("no pending override confirmation");
  }
  return { accepted: true, intent: { command } };
};

export const agentFormBack: IntentRule<"agent-form/back"> = (_raw, state, { command }) => {
  if (state.view !== "add-form") return reject("agent-form/back outside the add-form view");
  return { accepted: true, intent: { command } };
};
