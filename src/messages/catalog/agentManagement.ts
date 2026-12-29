// Part of the message catalog: Agent-management notices (4G; the panel's form and removal flow).

import type { Catalog } from "../catalogShape.js";

export const AGENT_MANAGEMENT_CATALOG: Pick<Catalog,
  | "agents.edit-not-found"
  | "agents.edit-bad-args"
  | "agents.added"
  | "agents.saved"
  | "agents.remove-not-found"
  | "agents.save-failed"
  | "agents.remove-failed"
  | "agents.removed"
> = {
  // --- agent-management notices (4G; the panel's form and removal flow) ---
  "agents.edit-not-found": {
    severity: "info", lifetime: "transient", dismissible: true,
    text: ({ agent }) => `Agent "${agent}" not found.`,
  },
  "agents.edit-bad-args": {
    severity: "info", lifetime: "transient", dismissible: true,
    text: ({ agent }) =>
      `Cannot pre-fill the args of "${agent}" — the stored agent definition is malformed (args must be an array of strings). Edit the setting "schaltpult.agents" to fix it.`,
  },
  "agents.added": {
    severity: "info", lifetime: "transient", dismissible: true,
    text: ({ name, scope }) =>
      `Added "${name}" to ${scope}. Env and further fields live under schaltpult.agents in Settings.`,
  },
  "agents.saved": {
    severity: "info", lifetime: "transient", dismissible: true,
    text: ({ name, scope }) =>
      `Saved "${name}" to ${scope}. Env and further fields live under schaltpult.agents in Settings.`,
  },
  "agents.remove-not-found": {
    severity: "info", lifetime: "transient", dismissible: true,
    text: ({ agent }) => `Agent "${agent}" was not found in your settings.`,
  },
  "agents.save-failed": {
    severity: "error", lifetime: "transient", dismissible: true,
    text: ({ agent, reason }) => `Saving "${agent}" failed: ${reason}`,
  },
  "agents.remove-failed": {
    severity: "error", lifetime: "transient", dismissible: true,
    text: ({ agent, reason }) => `Removing "${agent}" failed: ${reason}`,
  },
  "agents.removed": {
    severity: "info", lifetime: "transient", dismissible: true,
    text: ({ agent, scope, revealed }) =>
      `Removed "${agent}" from ${scope}.${revealed === undefined ? "" : ` The ${revealed} definition is now in effect.`}`,
  },
};
