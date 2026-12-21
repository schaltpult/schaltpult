// Shared path to the installed smoke-agent fixture used by the real-server and
// browser suites.

import { join } from "node:path";

export const SMOKE_AGENT = join(process.cwd(), "test/support/installedSmokeAgent.ts");
