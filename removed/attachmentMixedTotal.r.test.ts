// Extracted from ./attachmentMixedTotal.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// Nyquist gap fill (2026-10-06, phase 09): 09-07 Task 1's final behavior
// bullet — combined pasted-image (imageBytes) + client-file (bytes)
// attachments accumulate against ONE 20 MiB raw send-time total, exactly
// 20 MiB passes and 20 MiB + 1 byte fails, regardless of attachment order.
// The send-time gate is the D9-12 second gate (T-9-16): it must hold even
// when the bytes branch is bypassed by an imageBytes-first ordering.

import assert from "node:assert/strict";
import { buildBlocks } from "../src/attachments/blockBuilder.js";
import { MAX_CLIENT_FILE_TOTAL_BYTES } from "../src/attachments/limits.js";

const MIB = 1024 * 1024;
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

const caps = {
  embeddedContext: true,
  promptImage: true,
  promptAudio: false,
};

const pasted = (id: string, mib: number) => ({
  id,
  name: `${id}.png`,
  imageBytes: Buffer.concat([PNG, Buffer.alloc(mib * MIB - PNG.length)]),
  sniffedMime: "image/png",
});

const clientFile = (id: string, bytes: number) => ({
  id,
  name: `${id}.txt`,
  kind: "file" as const,
  bytes: Buffer.alloc(bytes, 0x61),
});

const failedReasons = (built: { outcomes: { status: string; reason?: string }[] }) =>
  built.outcomes.filter((o) => o.status === "failed").map((o) => o.reason);

describe("send-time combined total spans pasted imageBytes AND client-file bytes (D9-12 amended)", () => {

  it("mixed 20 MiB + 1 byte fails when the overshoot lands on a client-file attachment", async () => {
    const built = await buildBlocks({
      text: "x",
      attachments: [pasted("p1", 8), pasted("p2", 8), clientFile("c1", 2 * MIB), clientFile("c2", 2 * MIB), clientFile("c3", 1)],
      capabilities: caps,
    });
    assert.deepEqual(failedReasons(built), ["attachments exceed the total budget for this message"]);
    assert.equal(built.blocks.length, 5, "text + the four in-budget blocks only");
  });

  // ESCALATED (same BLOCKER): an imageBytes-only attachment list skips the
  // total gate entirely (no bytes-branch check runs).
  it("imageBytes-only prompts over the 20 MiB total also fail the send-time gate (no acceptance-path bypass)", async () => {
    const built = await buildBlocks({
      text: "x",
      attachments: [pasted("p1", 8), pasted("p2", 8), pasted("p3", 8)],
      capabilities: caps,
    });
    assert.ok(
      failedReasons(built).length > 0,
      `three 8 MiB pasted images = 24 MiB raw ≈ 32 MiB base64 — must not ship in one frame — got ${JSON.stringify(failedReasons(built))}`,
    );
    assert.equal(MAX_CLIENT_FILE_TOTAL_BYTES, 20 * MIB, "cap anchor");
  });
});
