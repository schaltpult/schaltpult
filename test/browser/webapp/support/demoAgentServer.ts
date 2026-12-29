import { agentServer } from "./agentServer";

/** A real server whose sole agent definition is the non-existent `demo-agent`. */
export async function demoAgentServer(opts: { stateDir?: string } = {}) {
  const ctx = await agentServer({
    configPrefix: "acp-config-",
    rawAgents: { "demo-agent": { command: "demo-agent", args: ["--acp"] } },
    ...(opts.stateDir === undefined ? {} : { stateDir: opts.stateDir }),
  });
  return { ...ctx.server, dispose: ctx.dispose };
}
