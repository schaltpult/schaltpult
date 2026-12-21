// N-3: the browser Agents family. The authority keys (including a claimed
// project id) are stripped, then the shared pure validator gates membership
// against this connection's own last posted rows and strict keys (an envelope
// carrying operationId/cwd/cursor is refused as an unknown key).
import { validateAgentsIntent } from "../../agentsView/intentValidator.js";
import type { AgentsIntent } from "../../agentsView/contract.js";
import type { AgentsAuthorityCommand } from "./types.js";
import { intentFields, projectBound, refuse } from "./shared.js";

const agentsIntent = projectBound<AgentsAuthorityCommand>((envelope, ctx) => {
  const { command, projectId, facts } = ctx;
  const agentsState = facts.agentsState?.(projectId)
    ?? { agentNames: [], sessionIds: [], sessionRows: [] };
  const verdict = validateAgentsIntent(intentFields(envelope), agentsState);
  if (!verdict.accepted) return refuse(`intent rejected: ${verdict.reason}`);
  // A grant without the current revision and a
  // sign-in without a method id are incomplete requests, never defaults.
  if (command === "agents/consent"
    && (verdict.intent.command !== "agents/consent" || typeof verdict.intent.revision !== "string")) {
    return refuse("agents/consent without a revision");
  }
  if (command === "agents/authenticate"
    && (verdict.intent.command !== "agents/authenticate" || typeof verdict.intent.methodId !== "string")) {
    return refuse("agents/authenticate without a methodId");
  }
  // The browser requires the full row identity for Forget —
  // the shared validator's optional pair must not let a bare session id in.
  if (command === "agents/forget-session"
    && (verdict.intent.command !== "agents/forget-session"
      || typeof verdict.intent.agentName !== "string"
      || typeof verdict.intent.cwd !== "string")) {
    return refuse("agents/forget-session without the full row identity");
  }
  return {
    ok: true,
    command: {
      command,
      target: { kind: "project", projectId },
      intent: verdict.intent as Extract<AgentsIntent, { command: AgentsAuthorityCommand }>,
    },
  };
});

export const AGENTS_AUTHORIZERS = {
  "agents/toggle-expand": agentsIntent,
  "agents/refresh": agentsIntent,
  "agents/load-more": agentsIntent,
  "agents/retry": agentsIntent,
  "agents/consent": agentsIntent,
  "agents/authenticate": agentsIntent,
  "agents/copy-result": agentsIntent,
  "agents/forget-session": agentsIntent,
  "agents/open-session": agentsIntent,
};
