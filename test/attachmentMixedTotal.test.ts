// Nyquist gap fill (2026-10-06, phase 09): 09-07 Task 1's final behavior
// bullet — combined pasted-image (imageBytes) + client-file (bytes)
// attachments accumulate against ONE 20 MiB raw send-time total, exactly
// 20 MiB passes and 20 MiB + 1 byte fails, regardless of attachment order.
// The send-time gate is the D9-12 second gate (T-9-16): it must hold even
// when the bytes branch is bypassed by an imageBytes-first ordering.

import assert from "node:assert/strict";
import { buildBlocks } from "../src/attachments/blockBuilder.js";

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
  kind: "image" as const,
  bytes: Buffer.concat([PNG, Buffer.alloc(mib * MIB - PNG.length)]),
  mimeType: "image/png",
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
  it("mixed exactly 20 MiB raw (8 pasted + 8 pasted + 4 client-file) passes in any order", async () => {
    for (const attachments of [
      [pasted("p1", 8), pasted("p2", 8), clientFile("c1", 2 * MIB), clientFile("c2", 2 * MIB)],
      [clientFile("c1", 2 * MIB), pasted("p1", 8), clientFile("c2", 2 * MIB), pasted("p2", 8)],
    ]) {
      const built = await buildBlocks({ text: "x", attachments, capabilities: caps });
      assert.deepEqual(failedReasons(built), [], `exactly 20 MiB must pass: ${JSON.stringify(attachments.map((a) => a.id))}`);
      assert.equal(built.blocks.length, 5, "text + 4 content blocks on the wire");
    }
  });

  // ESCALATED (Nyquist audit 2026-10-06): BLOCKER — blockBuilder.ts's
  // imageBytes branch (the 09.1 pasted-image seam) increments base64Total
  // but never checks it against MAX_CLIENT_FILE_TOTAL_BYTES; only the bytes
  // branch (line ~210) gates the 20 MiB total. A 20 MiB+1 mix whose
  // overshoot lands on a pasted image ships ~26.7 MiB of base64 in one
  // frame. Violates 09-07 Task 1 (single combined send-time total) and
  // T-9-16's dual-gate requirement. Unskip when fixed in src.
  it("mixed 20 MiB + 1 byte fails when the overshoot lands on a PASTED image (imageBytes last)", async () => {
    const built = await buildBlocks({
      text: "x",
      attachments: [clientFile("c1", 2 * MIB), clientFile("c2", 2 * MIB), clientFile("c3", 1), pasted("p1", 8), pasted("p2", 8)],
      capabilities: caps,
    });
    assert.ok(
      failedReasons(built).includes("attachments exceed the total budget for this message"),
      `the send-time total gate must catch the 20 MiB+1 mix from either side — got ${JSON.stringify(failedReasons(built))}`,
    );
  });
});
