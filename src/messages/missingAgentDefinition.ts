// One sentence and frame copy for a launch naming an agent absent from the
// current effective catalog (`configuration/missing-agent-definition`).

export const MISSING_AGENT_DEFINITION_HINT = "Open the agent management surface to add or restore this agent definition.";

export function missingAgentDefinitionReason(agentName: string): string {
  return `agent definition "${agentName}" is not in the current effective catalog`;
}

export function missingAgentDefinitionSentence(agentName: string, hint = MISSING_AGENT_DEFINITION_HINT): string {
  return `${agentName} is not in the current configuration. ${hint}`;
}
