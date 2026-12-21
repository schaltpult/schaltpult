// Extracted from ./serverUploadsUri.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 55-04 (UP-04, T-55-11/12/13): a pasted file:// string is refused by the
// browser host with a bounded answer and ZERO filesystem effects. Spies wrap
// the CommonJS fs/fs-promises objects before startStandalone so the real server
// process uses the wrapped functions; a positive control proves they are live.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// 8E: the command families moved into src/server/handlers/, so the "channel never
// does X" guards read the channel and every handler module together.
const CHANNEL_SOURCE = [
  "src/server/channel.ts",
  ...readdirSync(join(process.cwd(), "src/server/handlers"))
    .filter(name => name.endsWith(".ts"))
    .sort()
    .map(name => `src/server/handlers/${name}`),
].map(file => readFileSync(join(process.cwd(), file), "utf8")).join("\n");

describe("55-04 URI-only paste refusal (real server, fs spies)", () => {

  it("keeps the native URI read path and its test source untouched", () => {
    assert.equal(CHANNEL_SOURCE.includes('case "chat/attach-paste-uri"'), true, "browser dispatch owns the URI command");
    assert.equal(CHANNEL_SOURCE.includes("intent.uri"), false, "channel never reads the uri");
  });
});
