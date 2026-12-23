// The terminal client's two stored JSON files: concurrent clients keep each
// other's changes, and a damaged file never stops a later save.

import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openKeptTexts } from "../src/tui/keptText.js";
import { openViewSettings } from "../src/tui/viewSettings.js";

async function withDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "tui-stored-"));
  try {
    await run(dir);
  } finally {
    await rm(dir, { recursive: true });
  }
}

describe("terminal client: stored view settings and unsent texts", () => {
  it("does not lose another client's view choice", async () => {
    await withDir(async dir => {
      const path = join(dir, "view.json");
      const a = await openViewSettings(path);
      const b = await openViewSettings(path);
      a.set({ quiet: true });
      await a.saved();
      b.set({ last: { directory: "/x" } });
      await b.saved();
      const stored = JSON.parse(await readFile(path, "utf8")) as { quiet?: boolean; last?: { directory?: string } };
      assert.equal(stored.quiet, true);
      assert.deepEqual(stored.last, { directory: "/x" });
      const again = (await openViewSettings(path)).current();
      assert.deepEqual([again.quiet, again.last], [true, { directory: "/x" }]);
    });
  });

  it("reads only the changed field from what is on disk", async () => {
    await withDir(async dir => {
      const path = join(dir, "view.json");
      await writeFile(path, JSON.stringify({ quiet: true, askProject: true }));
      const store = await openViewSettings(path);
      store.set({ quiet: false });
      await store.saved();
      const stored = JSON.parse(await readFile(path, "utf8")) as { quiet?: boolean; askProject?: boolean };
      assert.equal(stored.quiet, false);
      assert.equal(stored.askProject, true, "the field this client did not change survives");
    });
  });

  it("still saves view settings after the file was damaged", async () => {
    await withDir(async dir => {
      const path = join(dir, "view.json");
      await writeFile(path, "{ broken");
      const errors: unknown[] = [];
      const store = await openViewSettings(path, error => { errors.push(error); });
      store.set({ quiet: true });
      await store.saved();
      assert.ok(errors.length >= 1);
      assert.equal((JSON.parse(await readFile(path, "utf8")) as { quiet?: boolean }).quiet, true);
      store.set({ askProject: true });
      await store.saved();
      const stored = JSON.parse(await readFile(path, "utf8")) as { quiet?: boolean; askProject?: boolean };
      assert.deepEqual([stored.quiet, stored.askProject], [true, true]);
    });
  });

  it("still saves kept texts after the file was damaged", async () => {
    await withDir(async dir => {
      const path = join(dir, "unsent.json");
      await writeFile(path, "{ broken");
      const errors: unknown[] = [];
      const texts = await openKeptTexts(path, error => { errors.push(error); });
      assert.equal(errors.length, 1);
      texts.keep({ project: "/p", title: "A", text: "first" });
      await texts.saved();
      texts.keep({ project: "/p", title: "B", text: "second" });
      await texts.saved();
      assert.deepEqual((await openKeptTexts(path)).list("/p").map(entry => entry.text), ["second", "first"]);
    });
  });
});
