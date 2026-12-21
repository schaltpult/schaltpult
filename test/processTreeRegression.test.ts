import { testV1Peer } from "./support/testInitialize.js";
import assert from "node:assert/strict";
import { existsSync, readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { inflateRawSync } from "node:zlib";
import sinon from "sinon";
import type { ClientConnection } from "@agentclientprotocol/sdk/unstable";
import type { ChatAggregateDeps } from "../src/chat/chatTypes.js";
import { createChatRegistry } from "../src/chat/chatRegistry.js";
import { spawnAgent } from "../src/connection/spawn.js";
import type { SpawnedAgent } from "../src/connection/spawnTypes.js";
import { RetirementUnconfirmedError } from "../src/processTree/retirement.js";
import { windowsBridgePath } from "../src/processTree/windows.js";
import { assertVsixExists, vsixPath } from "./support/vsixArchive.js";
import { readReadyTree } from "./support/processTreeFixture.js";
import { noopLog } from "../src/util/log.js";


export function running(pid: number): boolean {
  try {
    process.kill(pid, 0);
    if (process.platform === "linux") {
      const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
      return stat.slice(stat.lastIndexOf(")") + 2).split(" ")[0] !== "Z";
    }
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH" || (error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

export async function ready(agent: SpawnedAgent): Promise<number> {
  return (await readyTree(agent)).pid;
}

export async function readyTree(agent: SpawnedAgent): Promise<{ pid: number; grandchild: number }> {
  return readReadyTree(agent);
}

async function waitDead(pid: number): Promise<void> {
  const end = Date.now() + 5700;
  while (running(pid) && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
  assert.equal(running(pid), false, "resistant descendant must not execute after tree retirement grace");
}

function cleanup(agent: SpawnedAgent): void {
  if (agent.child.pid !== undefined) {
    try { process.kill(-agent.child.pid, "SIGKILL"); } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ESRCH") throw e;
    }
  }
}

// Skipped: each test waits out the real 5s tree-retirement grace (~18s total).
describe("T-2-08 real registry tree retirement", () => {
  for (const mode of ["term", "exited"]) {
    it(`retires descendants when root ${mode === "term" ? "exits on TERM" : "already exited"}; preserves another chat`, async () => {
      const registry = createChatRegistry();
      const agents: SpawnedAgent[] = [];
      const register = (role: string) => registry.register({
        agentName: role, cwd: process.cwd(),
        agentDefinition: { command: process.execPath, args: [resolve("dist-test/test/fixtures/processTreeChild.js"), role] },
        deps: {
          spawnAgent(agentDefinition, cwd) {
            const agent = spawnAgent(agentDefinition, cwd, { baseEnv: process.env });
            agents.push(agent);
            return agent;
          },
          createConnection: () => ({ peer: testV1Peer({} as ClientConnection), close() {} }),
          // start consumes only authMethods; this regression does not invoke ACP.
          initialize: async () => ({ authMethods: [] } as unknown as Awaited<ReturnType<ChatAggregateDeps["initialize"]>>),
          isAuthIntent: () => false,
          isAuthRequired: () => false, log: noopLog, emit() {}, onStateChange() {},
        },
      });
      const first = register(mode);
      const second = register("term");
      try {
        const startFirst = first.chat.start();
        const firstTree = await readyTree(agents[0]);
        await startFirst;
        const startSecond = second.chat.start();
        const secondTree = await readyTree(agents[1]);
        await startSecond;
        if (mode === "exited") await agents[0].exited;
        await registry.close(first.chatId);
        await waitDead(firstTree.pid);
        await waitDead(firstTree.grandchild);
        assert.equal(running(secondTree.pid), true, "other chat's descendant survives");
        assert.equal(running(secondTree.grandchild), true, "other chat's grandchild survives");
        await agents[0].kill();
      } finally {
        for (const agent of agents) cleanup(agent);
        await registry.shutdownAll(100);
      }
    });
  }

  it("keeps retirement pending after root exit and shares the same completion", async () => {
    const agent = spawnAgent({ command: process.execPath, args: [resolve("dist-test/test/fixtures/processTreeChild.js"), "term"] }, process.cwd(), { baseEnv: process.env });
    try {
      const tree = await readyTree(agent);
      const retirement = agent.kill();
      assert.strictEqual(agent.kill(), retirement);
      let retired = false;
      void retirement.then(() => { retired = true; });
      await agent.exited;
      await new Promise((r) => setImmediate(r));
      assert.equal(retired, false, "root exit must not complete retirement while descendants execute");
      assert.equal(running(tree.pid), true);
      await retirement;
      await waitDead(tree.pid);
      await waitDead(tree.grandchild);
    } finally { cleanup(agent); }
  });

  it("rejects non-ESRCH group signal errors instead of signaling only the parent", async () => {
    const agent = spawnAgent({ command: process.execPath, args: [resolve("dist-test/test/fixtures/processTreeChild.js"), "term"] }, process.cwd(), { baseEnv: process.env });
    await ready(agent);
    const error = Object.assign(new Error("permission denied"), { code: "EPERM" });
    const stub = sinon.stub(process, "kill").throws(error);
    const rootKill = sinon.spy(agent.child, "kill");
    try {
      await assert.rejects(agent.kill(), (actual: unknown) => {
        assert.ok(actual instanceof RetirementUnconfirmedError, `expected RetirementUnconfirmedError, got ${String(actual)}`);
        assert.match(actual.message, /cannot retire captured group/);
        assert.match(actual.message, /permission denied/);
        return true;
      });
      assert.equal(rootKill.called, false, "no unsafe parent-only fallback");
      assert.deepEqual(stub.firstCall.args, [-agent.child.pid!, "SIGTERM"]);
    } finally { stub.restore(); rootKill.restore(); cleanup(agent); }
  });
});

describe("Windows bridge packaging", () => {
  it("resolves the source helper without depending on cwd", () => {
    const expected = readFileSync("src/processTree/windowsBridge.ps1", "utf8");
    const original = process.cwd();
    const temporary = mkdtempSync(resolve(tmpdir(), "acpgui-asset-"));
    try {
      process.chdir(temporary);
      assert.equal(readFileSync(windowsBridgePath(), "utf8"), expected);
    } finally {
      process.chdir(original);
      rmSync(temporary, { recursive: true });
    }
  });

  const archiveTest =
    !existsSync(vsixPath()) && process.env.ACP_VERIFY_PACKAGE !== "1" ? it.skip : it;
  archiveTest("ships the exact helper at the bundle-relative path in the actual VSIX", () => {
    const source = readFileSync("src/processTree/windowsBridge.ps1");
    assert.deepEqual(readFileSync("dist/processTree/windowsBridge.ps1"), source);
    const bundle = readFileSync("dist/extension.js", "utf8");
    assert.ok(bundle.includes("windowsBridge.ps1"), "bundle retains runtime helper resolution");
    const archive = vsixPath();
    assertVsixExists(archive);
    const zip = readFileSync(archive);
    let end = zip.length - 22;
    while (end >= 0 && zip.readUInt32LE(end) !== 0x06054b50) end--;
    assert.ok(end >= 0, "ZIP end record exists");
    let position = zip.readUInt32LE(end + 16);
    const count = zip.readUInt16LE(end + 10);
    let found = false;
    for (let index = 0; index < count; index++) {
      assert.equal(zip.readUInt32LE(position), 0x02014b50);
      const nameLength = zip.readUInt16LE(position + 28);
      const name = zip.subarray(position + 46, position + 46 + nameLength).toString();
      if (name === "extension/dist/processTree/windowsBridge.ps1") {
        const local = zip.readUInt32LE(position + 42);
        const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
        const data = zip.subarray(start, start + zip.readUInt32LE(position + 20));
        const method = zip.readUInt16LE(position + 10);
        assert.ok(method === 0 || method === 8, "supported VSIX compression");
        assert.deepEqual(method === 8 ? inflateRawSync(data) : data, source);
        found = true;
      }
      position += 46 + nameLength + zip.readUInt16LE(position + 30) + zip.readUInt16LE(position + 32);
    }
    assert.ok(found, "actual VSIX contains the runtime helper");
  });
});
