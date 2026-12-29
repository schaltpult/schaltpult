// One server per state directory: the second one refuses to start, and a lock
// that a dead server left does not stay in the way.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { access, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { startStandalone } from "../src/server/server.js";
import { lockStateDir, STATE_DIR_LOCK_FILE, StateDirInUseError } from "../src/server/stateDirLock.js";
import { noopLog } from "../src/util/log.js";
import { withTempDir } from "./support/tempDir.js";

async function snapshotDir(dir: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const visit = async (current: string): Promise<void> => {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) await visit(path);
      else out[path.slice(dir.length + 1)] = (await readFile(path)).toString("base64");
    }
  };
  await visit(dir);
  return out;
}

async function withDir(run: (dir: string, lock: string) => Promise<void>): Promise<void> {
  await withTempDir("schaltpult-lock-", (dir) => run(dir, join(dir, STATE_DIR_LOCK_FILE)));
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

  it("a refused second start leaves the state and config documents byte-identical", async () => {
    await withDir(async dir => {
      const stateDir = join(dir, "state");
      const holderConfigDir = join(dir, "holder-config");
      const configDir = join(dir, "config");
      await mkdir(holderConfigDir, { recursive: true });
      await mkdir(configDir, { recursive: true });
      await writeFile(join(holderConfigDir, "agents.json"), "{}\n");
      await writeFile(join(configDir, "agents.json"), "{}\n");
      await writeFile(join(configDir, "settings.json"), JSON.stringify({ version: 1, settings: { promptHistory: "off" } }));
      const holder = await startStandalone({
        port: 0,
        config: { kind: "path", path: join(holderConfigDir, "agents.json") },
        stateDir,
      });
      try {
        await writeFile(join(stateDir, "prompt-history.json"), JSON.stringify({
          version: 1,
          projects: { P1: { version: 1, prompts: [{ text: "kept", at: 1 }] } },
        }));
        await writeFile(join(stateDir, "message-dismissals.json"), JSON.stringify({
          version: 1,
          dismissals: [{ key: "k", episode: 1, expiresAt: 1 }],
        }));
        const before = { state: await snapshotDir(stateDir), config: await snapshotDir(configDir) };
        await assert.rejects(
          startStandalone({ port: 0, config: { kind: "path", path: join(configDir, "agents.json") }, stateDir }),
          StateDirInUseError,
        );
        await new Promise(resolve => setTimeout(resolve, 200));
        assert.deepEqual(await snapshotDir(stateDir), before.state, "the refused start left the state documents byte-identical");
        assert.deepEqual(await snapshotDir(configDir), before.config, "the refused start left the config documents byte-identical");
      } finally {
        await holder.dispose();
      }
    });
  });
});
