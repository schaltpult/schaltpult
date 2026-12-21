// Extracted from ./serverUploadsIngress.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 55-03 (UP-01, AM-14): real-server ingress evidence for pasted images. The
// paste travels through the same strict authority chain and shared byte store
// as a picked file; the host decides acceptance and notice rules, never the
// declared mime. A failed setup disposes the server before rethrowing
// (AGENTS.md: never leak a child).
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const PNG_1X1 = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489" +
  "0000000d4944415478da63fcffff3f0000050002ff9c0f3f0000000049454e44ae426082",
  "hex",
);
const PNG_B64 = PNG_1X1.toString("base64");
const NOT_IMAGE_B64 = Buffer.from("this is definitely not a supported image").toString("base64");
// 8E: the command families moved into src/server/handlers/, so the "channel never
// does X" guards read the channel and every handler module together.
const CHANNEL_SOURCE = [
  "src/server/channel.ts",
  ...readdirSync(join(process.cwd(), "src/server/handlers"))
    .filter(name => name.endsWith(".ts"))
    .sort()
    .map(name => `src/server/handlers/${name}`),
].map(file => readFileSync(join(process.cwd(), file), "utf8")).join("\n");

describe("55-03 uploads ingress tracer (real server, real agent)", () => {

  it("keeps the channel free of the base64 decode after the ingress extraction", () => {
    assert.equal(
      CHANNEL_SOURCE.includes('Buffer.from(intent.bytesBase64, "base64")'),
      false,
      "the channel delegates decoding to uploadIngress",
    );
  });
});
