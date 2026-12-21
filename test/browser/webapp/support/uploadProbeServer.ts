// 55-04 (UP-04, T-55-11) test-only construction seam. It instruments the
// real CommonJS fs/fs-promises module objects BEFORE the standalone server is
// imported, so every read-class call on the server process is observable.
// test/browser is excluded from webpack and tsconfig.test.json: this never
// ships. Graceful SIGTERM shutdown follows shortTicketServer.ts.
import { createRequire } from "node:module";
import { join } from "node:path";

const require = createRequire(import.meta.url);
const token = process.env.ACP_FS_PROBE_TOKEN ?? "";
const READ_FUNCTIONS = [
  "stat", "lstat", "open", "opendir", "readdir", "readFile", "realpath", "access", "readlink", "createReadStream",
  "statSync", "lstatSync", "openSync", "opendirSync", "readdirSync", "readFileSync", "realpathSync", "accessSync", "readlinkSync", "createReadStreamSync",
];
if (token !== "") {
  for (const moduleName of ["node:fs", "node:fs/promises"]) {
    const object = require(moduleName) as Record<string, unknown>;
    for (const key of READ_FUNCTIONS) {
      const method = object[key];
      if (typeof method !== "function") continue;
      object[key] = function (...args: unknown[]): unknown {
        const first = args[0];
        const text = typeof first === "string" ? first : first instanceof URL ? first.href : Buffer.isBuffer(first) ? first.toString("utf8") : "";
        if (text.includes(token)) console.error(`fs-probe: ${key}`);
        return (method as (...inner: unknown[]) => unknown).apply(this, args);
      };
    }
  }
}

const { startStandalone } = await import("../../../../dist-test/src/server/server.js");
const { resolveStandaloneClientVersion } = await import("../../../../dist-test/src/server/standalonePorts.js");

const runtime = await startStandalone({
  port: 0,
  config: process.env.SCHALTPULT_CONFIG ? { kind: "path", path: process.env.SCHALTPULT_CONFIG } : { kind: "default" },
  clientVersion: await resolveStandaloneClientVersion(),
  webappMainPath: join(process.cwd(), "dist/webapp/main.js"),
});

let stopping = false;
const stop = async (): Promise<void> => {
  if (stopping) return;
  stopping = true;
  const result = await runtime.server.shutdown();
  console.error(`shutdown: ${JSON.stringify(result)}`);
  try { await runtime.dispose(); } catch (error) { console.error(`shutdown: ${String(error)}`); process.exitCode = 1; }
};
process.on("SIGINT", () => { void stop(); });
process.on("SIGTERM", () => { void stop(); });
if (process.send !== undefined) {
  process.channel?.unref();
  process.on("disconnect", () => { void stop(); });
}
console.log(runtime.url);
