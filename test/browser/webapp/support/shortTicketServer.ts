// 48-19 (TAB-03) test-only construction seam. It starts the REAL standalone
// server from dist-test with an explicit clone-ticket TTL, so the expiry and
// reuse cases can be observed without waiting a minute. `test/browser` is
// excluded from tsconfig.test.json and webpack: this file is never built into
// the shipped server.
import { installGracefulStop, parseSupportFlag, startProbeServer } from "./probeServer.ts";

const ttl = Number(process.env.ACP_CLONE_TTL_MS ?? "60000");
if (!Number.isFinite(ttl) || ttl <= 0) throw new Error("ACP_CLONE_TTL_MS must be a positive number");

const support = parseSupportFlag(process.argv.slice(2));
const runtime = await startProbeServer({
  cloneTicketTtlMs: ttl,
  ...(support === undefined ? {} : { support }),
});
// 49.1: the harness now sends SIGTERM (and closes its IPC channel) instead of
// SIGKILL. Retire every acquired agent through the real shutdown coordinator:
// each agent lives in its own detached group, so the seam dying alone leaves
// them behind.
installGracefulStop(runtime);
console.log(runtime.url);
