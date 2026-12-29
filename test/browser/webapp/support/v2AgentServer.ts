// One project, one ACP v2 agent definition (test/support/v2Agent.ts). The
// protocol-v2 specs differ only in their tmp-dir prefixes.
import { join } from "node:path";
import { agentServer, type AgentServerOptions, type AgentSpec } from "./agentServer";

const V2_AGENT = join(process.cwd(), "test/support/v2Agent.ts");

export const V2_AGENT_SPEC: AgentSpec = {
  key: "v2",
  displayName: "V2 Agent",
  // Node's typeless-package warning would surface as an agent stderr row.
  args: ["--no-warnings", V2_AGENT],
  protocol: "v2",
  env: { ACP_V2_AGENT_CHILD: "1" },
};

export const v2Server = (
  prefixes: { configPrefix: string; projectPrefix: string },
  options: Partial<Pick<AgentServerOptions, "cleanup" | "projectFiles" | "prepareProject" | "env" | "markers" | "gates">> = {},
) => agentServer({
  ...prefixes,
  cleanup: true,
  ...options,
  agents: [V2_AGENT_SPEC],
});
