// The words around "always allow" rules, the same in every client. What a rule
// covers is written by the host.

import { COMMAND_COPY } from "./commandCopy.js";

export const PERMISSION_RULE_COPY = {
  offer: "Always allow…",
  ask: "Always allow this?",
  help: "Requests that fit this rule are allowed without asking, one at a time. Everything else still asks.",
  trust: "The agent itself reports what it does. A rule saves clicks; it does not lock the agent in.",
  save: "Save rule and allow",
  back: "Back",
  title: COMMAND_COPY["panel.alwaysAllowed"].label,
  about: "What agents may do in this project without asking. New rules are made on a permission request.",
  empty: "No rules in this project.",
  loading: "Loading the rules…",
  remove: "Remove",
  removed: "The rule is removed.",
} as const;
