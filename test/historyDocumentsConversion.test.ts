// S07-F12: historyDocuments' read/write conversion must be symmetric — a
// malformed stored entry and unknown entry fields survive the next rewrite.

import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHistoryDocuments } from "../src/server/historyDocuments.js";
import { noopLog } from "../src/util/log.js";

describe("historyDocuments conversion symmetry", () => {
  it("keeps a malformed stored entry verbatim through the next rewrite", async () => {
    const root = await mkdtemp(join(tmpdir(), "acp-history-conversion-"));
    const stateDir = join(root, "state");
    try {
      await mkdir(stateDir, { recursive: true });
      const malformed = { cwd: "/cwd", sessionId: "broken", extra: { keep: true } };
      const valid = { cwd: "/cwd", sessionId: "keep", createdAt: 10, lastActiveAt: 11, futureField: "kept" };
      await writeFile(
        join(stateDir, "history.json"),
        JSON.stringify({ version: 1, projects: { A: { version: 1, agents: { agent: [malformed, valid] } } } }),
      );

      const docs = createHistoryDocuments({ stateDir, log: noopLog });
      try {
        await docs.load();
        const a = docs.forProject("A");
        assert.equal(a.history.entryFor("agent", "/cwd", "broken"), undefined, "the malformed entry is not projected");
        const loaded = a.history.entryFor("agent", "/cwd", "keep") as unknown as Record<string, unknown> | undefined;
        assert.equal(loaded?.futureField, "kept", "an unknown field of a valid entry is readable");

        a.recorder.onSessionNew("agent", "/cwd", "new", "prompt");
        await a.flush();

        const document = JSON.parse(await readFile(join(stateDir, "history.json"), "utf8")) as {
          projects: { A: { agents: { agent: Array<Record<string, unknown>> } } };
        };
        const entries = document.projects.A.agents.agent;
        assert.deepEqual(entries[0], malformed, "the malformed entry is re-emitted verbatim");
        const kept = entries.find((entry) => entry.sessionId === "keep");
        assert.equal(kept?.futureField, "kept", "the unknown field survives the rewrite");
        assert.ok(entries.some((entry) => entry.sessionId === "new"), "the new entry landed");
      } finally {
        await docs.flush().catch(() => {});
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
