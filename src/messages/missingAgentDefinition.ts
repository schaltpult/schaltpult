// One sentence and frame copy for a launch naming an agent absent from the
// current effective catalog (`configuration/missing-agent-definition`).

export const MISSING_AGENT_DEFINITION_HINT = "Open the agent management surface to add or restore this agent definition.";

export function missingAgentDefinitionReason(agentName: string): string {
  return `agent definition "${agentName}" is not in the current effective catalog`;
}

const MISSING_AGENT_DEFINITION_RECONNECT_HINT = "Add or restore it in the agent management surface, then reconnect.";

/** The reconnect refusal for an absent definition — the confirm-time check stays authoritative. */
export function missingAgentDefinitionReconnectMessage(agentName: string): string {
  return `Reconnect refused: ${missingAgentDefinitionReason(agentName)}. ${MISSING_AGENT_DEFINITION_RECONNECT_HINT}`;
}

export function missingAgentDefinitionSentence(agentName: string, hint = MISSING_AGENT_DEFINITION_HINT): string {
  return `${agentName} is not in the current configuration. ${hint}`;
}
