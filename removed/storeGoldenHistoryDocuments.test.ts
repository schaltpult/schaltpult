// Golden bytes for the four history documents: session/capability create,
// second session, dropProject, an unchanged flush and the seeded-with-unknowns
// update. Normalizes numeric timestamps and the temp-root prefix (design §6).
// Absent files are recorded as the literal "<absent>".

import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHistoryDocuments } from "../src/server/historyDocuments.js";
import type { HistoryTimer } from "../src/chat/historyStore.js";
import { checkStoreGolden, normalizeMsField, replaceLiteral } from "./support/storeGolden.js";

const FILES = ["history.json", "session-capabilities.json", "session-options.json", "session-commands.json"] as const;

type ManualHistoryTimer = {
  timer: HistoryTimer;
  fire(): void;
};

function manualHistoryTimer(): ManualHistoryTimer {
  const pending: Array<{ handle: object; run: () => void }> = [];
  return {
    timer: {
      start(run) {
        const handle = { id: pending.length + 1, unref: () => {} };
        pending.push({ handle, run });
        return handle as unknown as NodeJS.Timeout;
      },
      clear(handle) {
        const index = pending.findIndex((entry) => entry.handle === (handle as unknown as object));
        if (index >= 0) pending.splice(index, 1);
      },
    },
    fire() {
      const all = [...pending];
      pending.length = 0;
      for (const entry of all) entry.run();
    },
  };
}

function normalize(text: string, root: string): string {
  let out = replaceLiteral(text, root, "<root>");
  out = normalizeMsField(out, "createdAt");
  out = normalizeMsField(out, "lastActiveAt");
  return out;
}

describe("store golden: history documents", () => {
  const roots: string[] = [];
  afterEach(async () => {
    for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
  });

  it("pins the current bytes across the fixed mutation sequence", async () => {
    const root = await mkdtemp(join(tmpdir(), "acp-golden-history-"));
    roots.push(root);
    const stateDir = join(root, "state");
    const timer = manualHistoryTimer();
    const docs = createHistoryDocuments({ stateDir, log: () => {}, timerFactory: () => timer.timer });
    await docs.load();
    const steps: Record<string, string> = {};
    const snapshot = async (name: string): Promise<void> => {
      for (const fileName of FILES) {
        let text: string;
        try {
          text = await readFile(join(stateDir, fileName), "utf8");
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
          text = "<absent>";
        }
        steps[`${name}/${fileName}`] = text === "<absent>" ? text : normalize(text, root);
      }
    };

    const stores = docs.forProject("A");
    stores.recorder.onSessionNew("smoke", join(root, "project-a"), "s1", "first prompt");
    stores.capabilities.update("smoke", { sessionList: true, loadSession: false, sessionResume: true });
    await stores.flush();
    timer.fire();
    await docs.flush();
    await snapshot("01-session-and-capabilities");

    stores.recorder.onSessionNew("smoke", join(root, "project-a"), "s2", "second prompt");
    stores.capabilities.update("smoke", { sessionList: true, loadSession: true, sessionResume: true });
    await stores.flush();
    timer.fire();
    await docs.flush();
    await snapshot("02-second-session");

    assert.deepEqual(await docs.dropProject("A"), { ok: true, failed: [] });
    await snapshot("03-drop-project");

    await docs.flush();
    await snapshot("04-flush-unchanged");

    await writeFile(
      join(stateDir, "history.json"),
      JSON.stringify({
        version: 1,
        projects: {
          seed: {
            version: 1,
            agents: {
              smoke: [
                { cwd: "/work/seed", sessionId: "s9", createdAt: 1, lastActiveAt: 2, title: 123 },
                "hostile-string",
              ],
            },
          },
        },
        note: { keep: true },
      }),
      "utf8",
    );
    const seeded = createHistoryDocuments({ stateDir, log: () => {}, timerFactory: () => timer.timer });
    await seeded.load();
    const seededStores = seeded.forProject("B");
    seededStores.recorder.onSessionNew("smoke", join(root, "project-b"), "s3", "third prompt");
    await seededStores.flush();
    timer.fire();
    await seeded.flush();
    await snapshot("05-seeded-with-unknowns");

    await checkStoreGolden("historyDocuments", steps);
  });
});
