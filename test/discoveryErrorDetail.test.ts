// F10: a discovery listing error after process death carries the exit code and
// a redacted, bounded stderr tail (including clean exits and transport close races).
import assert from "node:assert/strict";
import { describe, it } from "mocha";
import type { AgentDefinition } from "../src/connection/spawnTypes.js";
import { discoveryTarget, realDiscoveryListingFixture } from "./support/discoveryListingFixture.js";

function makeFixture() {
  return realDiscoveryListingFixture({ clientName: "discovery-error-detail-test" });
}

describe("discovery process-death error detail", () => {
  it("keeps the exit code and redacted stderr tail in the error and log", async () => {
    const f = makeFixture();
    const secret = "discovery-s3cr3t-value";
    const definition: AgentDefinition = {
      command: "sh",
      args: ["-c", `echo "boom ${secret}" >&2; exit 3`, secret],
    };
    try {
      const outcome = await f.listing.expand(discoveryTarget(), definition);
      assert.equal(outcome.status, "error");
      assert.ok(outcome.status === "error");
      const error = outcome.error as Error;
      assert.match(error.message, /boom/);
      assert.match(error.message, /\[redacted\]/);
      assert.ok(!error.message.includes(secret), "the error message carries no secret");
      assert.match(error.message, /code 3/);
      assert.match(error.message, /signal none/);
      const terminal = f.failedLines();
      assert.equal(terminal.length, 1);
      assert.match(terminal[0]!.line, /boom/);
      assert.match(terminal[0]!.line, /\[redacted\]/);
      assert.match(terminal[0]!.line, /code 3/);
      assert.ok(!terminal[0]!.line.includes(secret));
      const emitted = f.events.find((entry) => entry.event.type === "error");
      assert.ok(emitted !== undefined && emitted.event.type === "error");
      const emittedError = emitted.event.error as Error;
      assert.match(emittedError.message, /boom/);
      assert.match(emittedError.message, /\[redacted\]/);
      assert.ok(!emittedError.message.includes(secret));
    } finally {
      await f.dispose();
    }
  });

  it("bounds a long stderr tail to the last characters like the chat crash row", async () => {
    const f = makeFixture();
    const script = "process.stderr.write('HEAD-' + 'x'.repeat(5000) + '-TAIL\\n'); process.exit(3);";
    const definition: AgentDefinition = { command: process.execPath, args: ["-e", script] };
    try {
      const outcome = await f.listing.expand(discoveryTarget(), definition);
      assert.equal(outcome.status, "error");
      assert.ok(outcome.status === "error");
      const message = (outcome.error as Error).message;
      assert.match(message, /TAIL/);
      assert.match(message, /code 3/);
      assert.ok(!message.includes("HEAD-"), "the error keeps the tail, not the head");
      assert.ok(message.length < 2500, `error message is bounded (${message.length} chars)`);
    } finally {
      await f.dispose();
    }
  });

  it("a clean exit keeps exit code 0 and the stderr tail", async () => {
    const f = makeFixture();
    const definition: AgentDefinition = { command: "sh", args: ["-c", "echo clean-boom >&2; exit 0"] };
    try {
      const outcome = await f.listing.expand(discoveryTarget(), definition);
      assert.equal(outcome.status, "error");
      assert.ok(outcome.status === "error");
      const message = (outcome.error as Error).message;
      assert.match(message, /clean-boom/);
      assert.match(message, /code 0/);
      assert.match(message, /signal none/);
    } finally {
      await f.dispose();
    }
  });
});
