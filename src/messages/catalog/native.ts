// Part of the message catalog: VS Code native messages (src/extension.ts, src/vscode/panel.ts).

import type { Catalog } from "../catalogShape.js";
import { COMMAND_COPY } from "../../presentation/commandCopy.js";

export const NATIVE_CATALOG: Pick<Catalog,
  | "agents.remove-hint"
  | "log.traffic-disabled"
  | "chat.stop-close-failed"
  | "options.none-session"
  | "options.none-model"
  | "options.hidden-session"
  | "options.hidden-model"
> = {
  // --- VS Code native messages (src/extension.ts, src/vscode/panel.ts) ---
  "agents.remove-hint": {
    severity: "info", lifetime: "transient", dismissible: true,
    text: () => "Right-click an agent row in the Agents view to remove it.",
  },
  "log.traffic-disabled": {
    severity: "warning", lifetime: "transient", dismissible: false, needsAction: true,
    text: () =>
      "Traffic logging is disabled. Enabling it logs every JSON-RPC frame — frames can include sensitive content (prompts, file contents, credentials).",
  },
  "chat.stop-close-failed": {
    severity: "warning", lifetime: "sticky", dismissible: true, needsAction: true,
    text: ({ title }) => `${COMMAND_COPY["chat.stopAndClose"].confirm} failed for ${title} — the agent process may still be running.`,
  },
  "options.none-session": {
    severity: "info", lifetime: "transient", dismissible: true,
    text: () => "This agent has no session options.",
  },
  "options.none-model": {
    severity: "info", lifetime: "transient", dismissible: true,
    text: () => "This agent has no model options.",
  },
  "options.hidden-session": {
    severity: "info", lifetime: "transient", dismissible: true,
    text: () => "This agent's session options are hidden by its agent definition.",
  },
  "options.hidden-model": {
    severity: "info", lifetime: "transient", dismissible: true,
    text: () => "This agent's model options are hidden by its agent definition.",
  },
};
