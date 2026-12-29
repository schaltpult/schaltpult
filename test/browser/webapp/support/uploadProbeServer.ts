// 55-04 (UP-04, T-55-11) test-only construction seam. It instruments the
// real CommonJS fs/fs-promises module objects BEFORE the standalone server is
// imported, so every read-class call on the server process is observable.
// test/browser is excluded from webpack and tsconfig.test.json: this never
// ships. Graceful SIGTERM shutdown follows shortTicketServer.ts.
import { createRequire } from "node:module";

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

const { installGracefulStop, startProbeServer } = await import("./probeServer.ts");
const runtime = await startProbeServer();
installGracefulStop(runtime);
console.log(runtime.url);
