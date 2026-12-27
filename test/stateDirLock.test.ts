// One server per state directory: the second one refuses to start, and a lock
// that a dead server left does not stay in the way.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { access, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startStandalone } from "../src/server/server.js";
import { lockStateDir, STATE_DIR_LOCK_FILE, StateDirInUseError } from "../src/server/stateDirLock.js";
import { noopLog } from "../src/util/log.js";

async function withDir(run: (dir: string, lock: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "schaltpult-lock-"));
  try { await run(dir, join(dir, STATE_DIR_LOCK_FILE)); } finally { await rm(dir, { recursive: true, force: true }); }
}

describe("state directory lock", () => {
  it("refuses a second owner and names the directory, until the first gives it back", async () => {
    await withDir(async (dir, lock) => {
      const unlock = await lockStateDir(dir, noopLog);
      await assert.rejects(lockStateDir(dir, noopLog), (error: Error) => error instanceof StateDirInUseError
        && error.message.includes(dir) && error.message.includes(`process ${process.pid}`));
      unlock();
      await assert.rejects(access(lock));
      (await lockStateDir(dir, noopLog))();
    });
  });

  it("replaces the lock of a process that is gone, and of an earlier one with the same number", async () => {
    await withDir(async (dir, lock) => {
      const dead = spawnSync(process.execPath, ["-e", ""]).pid;
      for (const owner of [{ pid: dead, token: "dead" }, { pid: process.pid, token: "earlier" }]) {
        await writeFile(lock, JSON.stringify(owner));
        const unlock = await lockStateDir(dir, noopLog);
        assert.notEqual(JSON.parse(await readFile(lock, "utf8")).token, owner.token);
        unlock();
      }
    });
  });

  it("tells a running owner from another process that got its number", async function () {
    if (process.platform === "win32") this.skip();
    await withDir(async (dir, lock) => {
      const child = spawn(process.execPath, ["-e", "process.stdin.resume()"], { stdio: ["pipe", "ignore", "ignore"] });
      try {
        await writeFile(lock, JSON.stringify({ pid: child.pid, token: "t" }));
        await assert.rejects(lockStateDir(dir, noopLog), /delete .*server\.lock/);
        await writeFile(lock, JSON.stringify({ pid: child.pid, token: "t", started: "another start" }));
        (await lockStateDir(dir, noopLog))();
      } finally {
        child.kill("SIGKILL");
        await once(child, "exit");
      }
    });
  });

  it("does not take a lock whose owner is about to write its number", async () => {
    await withDir(async (dir, lock) => {
      await writeFile(lock, "");
      await assert.rejects(lockStateDir(dir, noopLog), StateDirInUseError);
    });
  });

  it("leaves a lock alone that is no longer its own", async () => {
    await withDir(async (dir, lock) => {
      const unlock = await lockStateDir(dir, noopLog);
      await writeFile(lock, "another");
      unlock();
      assert.equal(await readFile(lock, "utf8"), "another");
    });
  });

  it("starts with a warning where no lock can be made", async () => {
    await withDir(async dir => {
      const file = join(dir, "file");
      await writeFile(file, "");
      const warnings: string[] = [];
      (await lockStateDir(join(file, "state"), { warn: line => { warnings.push(line); } }))();
      assert.match(warnings.join(), /cannot be locked/);
    });
  });

  it("a second server refuses to start; after the first one stopped it starts", async () => {
    await withDir(async dir => {
      const options = { port: 0, config: { kind: "path" as const, path: join(dir, "agents.json") }, stateDir: join(dir, "state") };
      const first = await startStandalone(options);
      try {
        await assert.rejects(startStandalone(options), StateDirInUseError);
      } finally {
        await first.dispose();
      }
      await (await startStandalone(options)).dispose();
    });
  });
});
