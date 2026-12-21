// B8: a failed temp-file write or fsync must remove the temp file, keeping the
// original error, before writeAtomicFile rejects.

import assert from "node:assert/strict";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeAtomicFile } from "../src/server/agentDefinitionStoreSupport.js";

type OpenFn = typeof import("node:fs/promises").open;
const fsPromises = require("node:fs/promises") as { open: OpenFn };

type Failure = "writeFile" | "sync";

async function assertTempCleaned(failure: Failure, error: Error): Promise<void> {
  const stateDir = await mkdtemp(join(tmpdir(), "acp-atomic-write-"));
  const realOpen = fsPromises.open;
  try {
    fsPromises.open = (async (...args: Parameters<OpenFn>) => {
      const handle = await realOpen(...args);
      return {
        writeFile: async () => {
          if (failure === "writeFile") throw error;
        },
        sync: async () => {
          if (failure === "sync") throw error;
        },
        close: () => handle.close(),
      } as unknown as Awaited<ReturnType<OpenFn>>;
    }) as OpenFn;
    await assert.rejects(
      () => writeAtomicFile(stateDir, "agents.json", JSON.stringify({ secret: { env: { TOKEN: "value" } } })),
      err => err === error,
      "the original write/sync error is rethrown",
    );
    assert.deepEqual(await readdir(stateDir), [], "no temp or target file remains after the failure");
  } finally {
    fsPromises.open = realOpen;
    await rm(stateDir, { recursive: true, force: true });
  }
}

describe("agent definition atomic write cleanup (B8)", () => {
  it("unlinks the temp file when writeFile fails", async () => {
    await assertTempCleaned("writeFile", Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" }));
  });

  it("unlinks the temp file when fsync fails", async () => {
    await assertTempCleaned("sync", Object.assign(new Error("EIO: i/o error"), { code: "EIO" }));
  });
});
