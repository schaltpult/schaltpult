// One project, one receipt agent whose marker log and release gate the spec
// reads and writes. The specs that share it differ only in their tmp-dir prefixes.
import { RECEIPT_AGENT_NAME } from "../../support/agents.js";
import { join } from "node:path";
import { agentServer } from "./agentServer";

const RECEIPT_AGENT = join(process.cwd(), "test/browser/webapp/support/receiptSmokeAgent.ts");

export const receiptServer = (prefixes: { configPrefix: string; projectPrefix: string }) => agentServer({
  ...prefixes,
  cleanup: false,
  marker: { fileName: "smoke-marker.log", envName: "SMOKE_MARKER" },
  gate: { fileName: "release", envName: "SMOKE_RELEASE" },
  agents: [{ key: "smoke", displayName: RECEIPT_AGENT_NAME, args: [RECEIPT_AGENT] }],
});
