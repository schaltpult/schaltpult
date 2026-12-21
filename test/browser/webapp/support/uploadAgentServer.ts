// One project, one upload agent definition; capabilities advertised by the real
// agent. The specs that share this fixture differ only in their tmp-dir prefixes.
import { join } from "node:path";
import { agentServer } from "./agentServer";

const UPLOAD_AGENT = join(process.cwd(), "test/browser/webapp/support/uploadSmokeAgent.ts");

export const uploadServer = (prefixes: { configPrefix: string; projectPrefix: string }) => agentServer({
  ...prefixes,
  cleanup: false,
  marker: { fileName: "upload-marker.log", envName: "UPLOAD_MARKER" },
  exposeConfigDir: true,
  agents: [{
    key: "smoke",
    displayName: "Upload Agent",
    args: [UPLOAD_AGENT],
    env: { UPLOAD_CAPS: "image,audio,embedded" },
  }],
});
