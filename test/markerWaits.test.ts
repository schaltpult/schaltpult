// Focused tests for the shared marker polling helpers (waitForMarkerLines and
// waitForMarkerPrefix) used by real-server suites and browser fixtures.
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { createMarkerReader, waitForMarkerLines, waitForMarkerPrefix } from "./support/serverWaits.js";

describe("marker waits", () => {
  it("waitForMarkerLines resolves once the predicate matches lines read from the file", async () => {
    const dir = await mkdtemp(join(tmpdir(), "acp-marker-wait-"));
    const path = join(dir, "marker.log");
    try {
      await writeFile(path, "first\n");
      const lines = createMarkerReader(path);
      const seen: string[][] = [];
      setTimeout(() => { void writeFile(path, "first\nsecond\n"); }, 30);
      await waitForMarkerLines(lines, current => {
        seen.push(current);
        return current.includes("second");
      }, "second marker", 2_000);
      assert.ok(seen.at(-1)?.includes("second"));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("waitForMarkerPrefix counts lines with the prefix and ignores other lines", async () => {
    const dir = await mkdtemp(join(tmpdir(), "acp-marker-wait-"));
    const path = join(dir, "marker.log");
    try {
      await writeFile(path, "other\nprompt-start:a\nprompt-start:b\nprompt-done\n");
      const lines = createMarkerReader(path);
      await waitForMarkerPrefix(lines, "prompt-start:", 2, 500);
      await assert.rejects(waitForMarkerPrefix(lines, "prompt-start:", 3, 60), /timed out waiting for marker prompt-start: x3/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
