// Agent add-form intent rules.
// The view, the shown chat and the allowed keys are checked before a rule runs (../panelIntents.ts).

import type { AgentLiteralFormValues } from "../../discovery/agentConfig.js";
import { isPlainObject } from "../../util/guards.js";
import { accept, reject, type IntentRule } from "./shared.js";

/** Shape gate of the form values: the reason to reject them, or undefined.
 * args is DATA, never shell syntax; every element must be a string. Content
 * rules live in validateLiteralAgentForm at the write. */
function malformedValues(values: unknown): string | undefined {
  if (!isPlainObject(values)) return "malformed values";
  for (const field of ["name", "displayName", "command"] as const) {
    if (typeof values[field] !== "string") return `non-string ${field}`;
  }
  if (!Array.isArray(values.args)) return "non-array args";
  for (const element of values.args) {
    if (typeof element !== "string") return "non-string args element";
  }
  return undefined;
}

export const agentFormSubmitArgv: IntentRule<"agent-form/submit-argv"> = (raw) => {
  const malformed = malformedValues(raw.values);
  if (malformed !== undefined) return reject(malformed);
  return accept({
    values: raw.values as unknown as AgentLiteralFormValues,
  });
};

export const agentFormOverrideAccept: IntentRule<"agent-form/override-accept"> = (raw, state) => {
  if (state.pendingForm === undefined) {
    return reject("no pending override confirmation");
  }
  const malformed = malformedValues(raw.values);
  if (malformed !== undefined) return reject(malformed);
  return accept({ values: raw.values as unknown as AgentLiteralFormValues });
};
