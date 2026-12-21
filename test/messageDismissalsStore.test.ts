// Messages refactor 3A: the server's file-backed dismissal store
// (message-dismissals.json under the state root). Real temp directories.
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MESSAGE_DISMISSALS_FILE, createMessageDismissalsStore } from "../src/server/messageDismissalsStore.js";
import { noopLog, type Log } from "../src/util/log.js";
const collectLog = (sink: (line: string) => void): Log => ({ error: sink, warn: sink, info: sink, debug: sink });


async function withState(run: (dir: string, logs: string[]) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "acp-dismissals-"));
  try {
    await run(dir, []);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe("file-backed message dismissal store (3A)", () => {
  it("round-trips a dismissal across a reload", () => withState(async (dir, logs) => {
    const first = createMessageDismissalsStore({ stateDir: dir, log: collectLog((l) => logs.push(l)), now: () => 1000 });
    await first.load();
    first.add("p1\u0000turn.stalled:chat:c1", 2, 9000);
    await first.flush();
    const document = JSON.parse(await readFile(join(dir, MESSAGE_DISMISSALS_FILE), "utf8")) as Record<string, unknown>;
    assert.deepEqual(document, { version: 1, dismissals: [{ key: "p1\u0000turn.stalled:chat:c1", episode: 2, expiresAt: 9000 }] });

    const second = createMessageDismissalsStore({ stateDir: dir, log: collectLog((l) => logs.push(l)), now: () => 1000 });
    await second.load();
    assert.equal(second.has("p1\u0000turn.stalled:chat:c1", 2), true);
    assert.equal(second.has("p1\u0000turn.stalled:chat:c1", 3), false);
    assert.deepEqual(logs, []);
  }));

  it("prunes expired records on load and rewrites the file without them", () => withState(async (dir) => {
    await writeFile(join(dir, MESSAGE_DISMISSALS_FILE), JSON.stringify({
      version: 1,
      dismissals: [
        { key: "old", episode: 0, expiresAt: 500 },
        { key: "live", episode: 0, expiresAt: 5000 },
        { key: 7, episode: 0, expiresAt: 5000 },
      ],
    }));
    const store = createMessageDismissalsStore({ stateDir: dir, log: noopLog, now: () => 1000 });
    await store.load();
    assert.deepEqual(store.records().map((r) => r.key), ["live"]);
    await store.flush();
    const document = JSON.parse(await readFile(join(dir, MESSAGE_DISMISSALS_FILE), "utf8")) as { dismissals: { key: string }[] };
    assert.deepEqual(document.dismissals.map((r) => r.key), ["live"]);
  }));

  it("a quiet start does not create the file", () => withState(async (dir) => {
    const store = createMessageDismissalsStore({ stateDir: dir, log: noopLog });
    await store.load();
    await store.flush();
    assert.deepEqual(await readdir(dir), []);
  }));

  it("starts empty and logs on a malformed or wrong-version file, and the next add replaces it", () => withState(async (dir, logs) => {
    await writeFile(join(dir, MESSAGE_DISMISSALS_FILE), "{ not json");
    const store = createMessageDismissalsStore({ stateDir: dir, log: collectLog((l) => logs.push(l)), now: () => 1000 });
    await store.load();
    assert.deepEqual(store.records(), []);
    assert.equal(logs.length, 1);
    assert.match(logs[0]!, /messageDismissals store: ignoring/);
    store.add("k", 0, 5000);
    await store.flush();
    const document = JSON.parse(await readFile(join(dir, MESSAGE_DISMISSALS_FILE), "utf8")) as { version: number };
    assert.equal(document.version, 1);

    await writeFile(join(dir, MESSAGE_DISMISSALS_FILE), JSON.stringify({ version: 9, dismissals: [] }));
    const other = createMessageDismissalsStore({ stateDir: dir, log: collectLog((l) => logs.push(l)) });
    await other.load();
    assert.deepEqual(other.records(), []);
  }));

  it("an unusable state root keeps the store in memory and logs once", async () => {
    const logs: string[] = [];
    const store = createMessageDismissalsStore({ stateDir: "relative/path", log: collectLog((l) => logs.push(l)) });
    await store.load();
    store.add("k", 0, Date.now() + 10_000);
    await store.flush();
    assert.equal(store.has("k", 0), true);
    assert.equal(logs.length, 1);
  });
});
