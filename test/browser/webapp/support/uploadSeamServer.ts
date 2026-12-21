// 55-08 test-only construction seam. Starts the REAL standalone server from
// dist-test with an env-gated ingestion yield, so a spec can hold an upload in
// its host-reading state and Duplicate it from another tab. When
// ACP_UPLOAD_GATE_FILE is set the yield polls until that file exists; without
// it the default setImmediate runs. `test/browser` is excluded from webpack and
// tsconfig.test.json: this never ships. Graceful SIGTERM shutdown follows
// shortTicketServer.ts.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { startStandalone } from "../../../../dist-test/src/server/server.js";
import { resolveStandaloneClientVersion } from "../../../../dist-test/src/server/standalonePorts.js";

const gateFile = process.env.ACP_UPLOAD_GATE_FILE;
const uploadYield = gateFile === undefined || gateFile === ""
  ? undefined
  : async (): Promise<void> => {
      while (!existsSync(gateFile)) await new Promise<void>(resolve => setTimeout(resolve, 20));
    };

const runtime = await startStandalone({
  port: 0,
  config: process.env.SCHALTPULT_CONFIG ? { kind: "path", path: process.env.SCHALTPULT_CONFIG } : { kind: "default" },
  clientVersion: await resolveStandaloneClientVersion(),
  // dist-test serves its own CommonJS build; the browser needs the built bundle.
  webappMainPath: join(process.cwd(), "dist/webapp/main.js"),
  ...(uploadYield === undefined ? {} : { uploadYield }),
});

let stopping = false;
const stop = async (): Promise<void> => {
  if (stopping) return;
  stopping = true;
  const result = await runtime.server.shutdown();
  console.error(`shutdown: ${JSON.stringify(result)}`);
  try {
    await runtime.dispose();
  } catch (error) {
    console.error(`shutdown: listener close failed: ${String(error)}`);
    process.exitCode = 1;
    return;
  }
  process.exitCode = result.confirmed ? 0 : 1;
};
process.on("SIGINT", () => { void stop(); });
process.on("SIGTERM", () => { void stop(); });
if (process.send !== undefined) {
  process.channel?.unref();
  process.on("disconnect", () => { void stop(); });
}
console.log(runtime.url);
